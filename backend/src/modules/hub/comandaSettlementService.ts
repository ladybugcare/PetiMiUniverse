/**
 * Serviço de liquidação atômica da comanda (settle).
 * Orquestra preview → idempotência → RPC hub_settle_comanda → efeitos eventuais.
 */

import { randomUUID } from 'crypto';
import { supabaseAdmin } from '../../config/supabase.js';
import { computeCanonicalPayloadHash } from './hubReceivableServiceLine.js';
import { buildComandaSettlementPreview } from './comandaSettlementPreview.js';
import {
  allocatePaymentsFifo,
  BALANCE_EPSILON,
  isComandaSettleV1Enabled,
  round2,
  type SettleComandaInput,
  type SettleComandaResult,
  type SettlementAllocationPlan,
  type SettlementMode,
  type SettlementPaymentLineInput,
} from './comandaSettlementTypes.js';
import { validatePaymentCashSession } from './hubFinanceLedger.js';
import {
  applyCompetenceDateToReceivables,
  cashDispositionForPayments,
  persistComandaSaleDate,
  resolveSaleDateForActor,
} from './hubSaleDateApply.js';
import { resolveSalePaymentPosting, SaleDatePolicyError } from './hubSaleDatePolicy.js';
import { assertFinancialWritesEnabled } from './hubFinancialWritePause.js';
import {
  redeemPackageBalancesOnCheckout,
  fulfillPackagePurchasesOnComandaCheckout,
} from './hubPackagesService.js';
import { markHubAppointmentPaidFromReceivable } from './appointmentPaidFromBilling.js';

export class SettlementError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(message: string, status: number, code: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function mapRpcError(msg: string): SettlementError | null {
  const m = String(msg || '');
  if (m.includes('IDEMPOTENCY_PAYLOAD_MISMATCH')) {
    return new SettlementError('Chave de idempotência reutilizada com payload diferente', 409, 'IDEMPOTENCY_PAYLOAD_MISMATCH');
  }
  if (m.includes('BALANCE_CHANGED')) {
    return new SettlementError('O saldo da comanda mudou. Confirme novamente.', 409, 'BALANCE_CHANGED');
  }
  if (m.includes('COMANDA_NOT_OPEN')) {
    return new SettlementError('Comanda não está aberta', 409, 'COMANDA_NOT_OPEN');
  }
  if (m.includes('PACKAGE_BALANCE_EXHAUSTED') || m.includes('PACKAGE_BALANCE_NOT_ACTIVE')) {
    return new SettlementError('Saldo de pacote insuficiente ou inativo', 409, 'PACKAGE_BALANCE_EXHAUSTED');
  }
  if (m.includes('Baixa manual bloqueada')) {
    if (m.includes('Mercado Pago')) {
      return new SettlementError(
        'Há uma cobrança Mercado Pago ainda pagável nesta comanda. O Hub não invalida essa Order. Resolva a cobrança no provedor antes de receber localmente.',
        409,
        'RECEBE_MP_CHARGE_OPEN',
      );
    }
    return new SettlementError(
      'Baixa manual bloqueada: há cobrança por aproximação em andamento ou pagamento InfinitePay pendente nesta comanda. Regularize a cobrança antes de receber manualmente.',
      409,
      'RECEBE_PAYMENT_UNRESOLVED',
    );
  }
  if (m.includes('40P01') || m.toLowerCase().includes('deadlock')) {
    return new SettlementError('Conflito de concorrência. Tente novamente.', 409, 'RETRY');
  }
  return null;
}

async function lookupIdempotencyReplay(opts: {
  clinicId: string;
  key: string;
  payloadHash: string;
}): Promise<SettleComandaResult | null> {
  const { data } = await supabaseAdmin
    .from('hub_financial_idempotency_requests')
    .select('payload_hash, response, created_by_user_id')
    .eq('clinic_id', opts.clinicId)
    .eq('operation', 'settle_comanda')
    .eq('idempotency_key', opts.key)
    .maybeSingle();
  if (!data) return null;
  if (String(data.payload_hash) !== opts.payloadHash) {
    throw new SettlementError(
      'Chave de idempotência reutilizada com payload diferente',
      409,
      'IDEMPOTENCY_PAYLOAD_MISMATCH',
    );
  }
  const response = (data.response ?? {}) as Record<string, unknown>;
  return {
    replayed: true,
    settlement_id: String(response.settlement_id ?? opts.key),
    receivable_ids: Array.isArray(response.receivable_ids) ? response.receivable_ids.map(String) : [],
    payment_ids: Array.isArray(response.payment_ids) ? response.payment_ids.map(String) : [],
    allocations: Array.isArray(response.allocations)
      ? (response.allocations as SettleComandaResult['allocations'])
      : [],
    comanda: (response.comanda as Record<string, unknown>) ?? {},
    detail: response.detail as Record<string, unknown> | undefined,
  };
}

async function listOpenIntentIdsForComanda(clinicId: string, comandaId: string): Promise<string[]> {
  const { data } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('source_type', 'comanda')
    .eq('source_id', comandaId)
    .in('status', ['open', 'creating', 'creation_unknown'])
    .neq('provider', 'mercadopago');
  return (data ?? []).map((r) => String(r.id));
}

/** Processa inbox Recebe pendente ligada a intents da comanda (consulta externa possível). */
export async function drainPendingRecebeForComanda(clinicId: string, comandaId: string): Promise<void> {
  try {
    const intentIds = await listOpenIntentIdsForComanda(clinicId, comandaId);
    if (!intentIds.length) return;
    const { data: inbox } = await supabaseAdmin
      .from('hub_payment_webhook_inbox')
      .select('id')
      .eq('clinic_id', clinicId)
      .in('status', ['received', 'failed'])
      .order('created_at', { ascending: true })
      .limit(20);
    if (!inbox?.length) return;
    const { processInboxItem } = await import('./recebe/recebeInbox.js');
    for (const row of inbox) {
      try {
        await processInboxItem(String(row.id));
      } catch (e) {
        console.warn('[settle] drain recebe inbox item failed', row.id, (e as Error).message);
      }
    }
  } catch (e) {
    console.warn('[settle] drainPendingRecebeForComanda', (e as Error).message);
  }
}

export async function getSettlementPreview(opts: {
  clinicId: string;
  comandaId: string;
  syncOriginKeys?: Set<string> | null;
  /**
   * Opcional (só leitura, best-effort): monta o snapshot da origem para preencher
   * `origin_in_sync` e `origin_divergence`. Não use no settle (custo + não bloqueante).
   */
  includeOriginCheck?: boolean;
}) {
  const desiredOriginLinesPromise = opts.includeOriginCheck
    ? import('./hubComandasController.js').then(({ loadComandaDesiredOriginLines }) =>
        loadComandaDesiredOriginLines(opts.comandaId, opts.clinicId),
      )
    : undefined;
  await drainPendingRecebeForComanda(opts.clinicId, opts.comandaId);
  return buildComandaSettlementPreview({
    clinicId: opts.clinicId,
    comandaId: opts.comandaId,
    desiredOpenOriginKeys: opts.syncOriginKeys ?? null,
    desiredOriginLinesPromise,
  });
}

async function runEventualEffects(opts: {
  clinicId: string;
  comandaId: string;
  actorUserId: string | null;
  receivableIds: string[];
  mode: SettlementMode;
  comanda: Record<string, unknown>;
  openItems: Array<Record<string, unknown>>;
}) {
  const { clinicId, comandaId, actorUserId, receivableIds, mode, comanda, openItems } = opts;
  try {
    // Pacote: redeem/fulfill podem já ter rodado na RPC; retry idempotente.
    const hasPkg = openItems.some((it) => it.package_balance_id);
    if (hasPkg && String(comanda.origin_type) !== 'package') {
      await redeemPackageBalancesOnCheckout({
        clinicId,
        comandaId,
        staffUserId: actorUserId,
      });
    }
    if (String(comanda.origin_type) === 'package' && comanda.origin_id && comanda.guardian_id) {
      const packagePurchaseLines = openItems
        .filter((it) => String(it.origin_type) === 'package_purchase' && it.origin_id)
        .map((it) => ({
          packageId: String(it.origin_id),
          petId: (it.pet_id as string | null) ?? null,
        }));
      if (packagePurchaseLines.length) {
        await fulfillPackagePurchasesOnComandaCheckout({
          clinicId,
          comandaId,
          purchaseGroupId: String(comanda.origin_id),
          guardianId: String(comanda.guardian_id),
          packagePurchaseLines,
          purchasedReceivableId: receivableIds[0] ?? null,
        });
      }
    }

    for (const rid of receivableIds) {
      try {
        await markHubAppointmentPaidFromReceivable({ clinicId, receivableId: rid });
      } catch (e) {
        console.warn('[settle] mark appointment paid', rid, (e as Error).message);
      }
    }

    const { tryAutoCloseComanda, refreshComandaFinancialStatus } = await import('./hubComandasController.js');
    await refreshComandaFinancialStatus(comandaId, clinicId, comanda);
    if (mode === 'receive') {
      await tryAutoCloseComanda(comandaId, clinicId);
    }

    await supabaseAdmin
      .from('hub_comandas')
      .update({ settlement_effects_pending_at: null })
      .eq('id', comandaId)
      .eq('clinic_id', clinicId);
  } catch (e) {
    console.error('[settle] eventual effects failed; marker kept', (e as Error).message);
  }
}

/**
 * Liquidação atômica. Replay sem efeitos financeiros extras.
 */
export async function settleComanda(input: SettleComandaInput): Promise<SettleComandaResult> {
  if (!isComandaSettleV1Enabled()) {
    throw new SettlementError('Settle desabilitado', 503, 'SETTLE_DISABLED');
  }
  await assertFinancialWritesEnabled();

  let resolvedSale;
  try {
    resolvedSale = await resolveSaleDateForActor({
      userId: input.actorUserId,
      clinicId: input.clinicId,
      saleDate: input.saleDate,
      reason: input.saleDateReason,
    });
  } catch (e) {
    if (e instanceof SaleDatePolicyError) {
      throw new SettlementError(e.message, e.status, e.code);
    }
    throw e;
  }
  let cashDisposition: 'drawer_today' | 'already_closed' | null = null;

  const payloadHash = computeCanonicalPayloadHash({
    comanda_id: input.comandaId,
    mode: input.mode,
    payments: input.payments,
    groups: input.groups,
    expected_balance_due: input.expectedBalanceDue,
    preview_token: input.previewToken,
    sale_date: resolvedSale.saleDate,
    sale_date_reason: resolvedSale.reason,
    cash_disposition: input.cashDisposition ?? null,
  });

  // 1) Replay ANTES da validação de saldo
  const replay = await lookupIdempotencyReplay({
    clinicId: input.clinicId,
    key: input.idempotencyKey,
    payloadHash,
  });
  if (replay) {
    // Completa efeitos eventuais pendentes (idempotentes), sem novo dinheiro.
    void runEventualEffects({
      clinicId: input.clinicId,
      comandaId: input.comandaId,
      actorUserId: input.actorUserId ?? null,
      receivableIds: replay.receivable_ids,
      mode: input.mode,
      comanda: replay.comanda,
      openItems: [],
    });
    return replay;
  }

  await drainPendingRecebeForComanda(input.clinicId, input.comandaId);
  const preview = await buildComandaSettlementPreview({
    clinicId: input.clinicId,
    comandaId: input.comandaId,
  });

  if (!preview.origin_in_sync && preview.open_item_ids.length >= 0) {
    // origin_in_sync só é false quando desired keys foram passadas; no settle padrão é true.
  }
  if (preview.preview_token !== input.previewToken) {
    throw new SettlementError('O saldo da comanda mudou. Confirme novamente.', 409, 'BALANCE_CHANGED', {
      preview,
    });
  }
  if (Math.abs(preview.balance_due - input.expectedBalanceDue) > BALANCE_EPSILON) {
    throw new SettlementError('O saldo da comanda mudou. Confirme novamente.', 409, 'BALANCE_CHANGED', {
      preview,
    });
  }

  if (preview.active_payment_link && input.mode === 'receive' && !input.acknowledgeActivePaymentLink) {
    throw new SettlementError(
      'Há um link de pagamento ativo. Confirme para invalidá-lo e receber localmente.',
      409,
      'ACTIVE_PAYMENT_LINK',
      { preview },
    );
  }
  if (input.mode === 'receive') {
    const { assertNoUnresolvedMercadoPagoChargeForComanda } = await import(
      './recebe/recebeMercadoPagoIntegrity.js'
    );
    try {
      await assertNoUnresolvedMercadoPagoChargeForComanda({
        clinicId: input.clinicId,
        comandaId: input.comandaId,
      });
    } catch (error) {
      const err = error as Error & { status?: number; code?: string };
      throw new SettlementError(err.message, err.status || 409, err.code || 'RECEBE_MP_CHARGE_OPEN', {
        preview,
      });
    }
  }

  if (input.mode === 'receive' && !preview.allow_by_pet) {
    // by_pet already blocked when residual > 0 via allow_by_pet; callers must not send by_pet groups wrongly
  }

  // Pagamento posterior de título já faturado nasce com a data de hoje.
  const billingOpenItems = (preview.open_item_ids?.length ?? 0) > 0;
  const paymentSaleDate = billingOpenItems ? resolvedSale.saleDate : null;
  try {
    cashDisposition = cashDispositionForPayments({
      payments: input.payments,
      saleIsPast: Boolean(paymentSaleDate),
      disposition: input.cashDisposition,
    });
  } catch (e) {
    if (e instanceof SaleDatePolicyError) {
      throw new SettlementError(e.message, e.status, e.code);
    }
    throw e;
  }

  // Valida sessão de caixa para dinheiro operacional. Correção histórica não usa gaveta.
  for (const pay of input.payments) {
    const posting = resolveSalePaymentPosting({
      paymentMethod: String(pay.payment_method),
      saleDate: paymentSaleDate,
      reason: resolvedSale.reason,
      cashDisposition,
      cashSessionId: pay.cash_session_id ?? null,
    });
    if (String(pay.payment_method) === 'cash' && !posting.skipCashSession) {
      const cashCheck = await validatePaymentCashSession({
        clinicId: input.clinicId,
        cashSessionId: pay.cash_session_id ?? null,
        receivableUnitId: input.unitId ?? null,
        paymentMethod: pay.payment_method,
      });
      if (!cashCheck.ok) {
        throw new SettlementError(cashCheck.error || 'Sessão de caixa inválida', cashCheck.status ?? 400, 'CASH_SESSION');
      }
    }
  }

  if (resolvedSale.isPast && billingOpenItems) {
    await persistComandaSaleDate({
      clinicId: input.clinicId,
      comandaId: input.comandaId,
      resolved: resolvedSale,
      userId: input.actorUserId ?? null,
    });
  }

  const { data: comandaRow } = await supabaseAdmin
    .from('hub_comandas')
    .select('*')
    .eq('id', input.comandaId)
    .eq('clinic_id', input.clinicId)
    .maybeSingle();
  if (!comandaRow || String(comandaRow.status) !== 'aberta') {
    throw new SettlementError('Comanda não está aberta', 409, 'COMANDA_NOT_OPEN');
  }

  // Monta plano de alocação FIFO
  let allocations: SettlementAllocationPlan[] = [];
  if (input.mode === 'receive' && input.payments.length > 0) {
    const existing = preview.receivables
      .filter((r) => r.balance_amount > BALANCE_EPSILON)
      .map((r) => ({
        receivable_id: r.receivable_id,
        balance_amount: r.balance_amount,
        created_at: r.created_at,
      }));
    // Grupos já vêm no formato CheckoutBillGroup com final_amount líquido pós-desconto.
    const newGroupBalances = input.groups.map((g, idx) => ({
      group_index: idx,
      balance_amount: round2(Number(g.final_amount ?? 0)),
    }));

    allocations = allocatePaymentsFifo({
      payments: input.payments,
      existingReceivables: existing,
      newGroupBalances,
      settleIdempotencyKey: input.idempotencyKey,
    });
  }

  if (input.mode !== 'bill_only' && (input.payments?.length ?? 0) > 0) {
    const { assertManualPaymentAllowedForComanda } = await import('./recebe/recebeSourceOwnership.js');
    await assertManualPaymentAllowedForComanda(input.clinicId, input.comandaId);
  }

  const supersedeIds = input.preserveOpenIntents
    ? []
    : await listOpenIntentIdsForComanda(input.clinicId, input.comandaId);

  // Transform groups to bill RPC shape if needed — callers should pass CheckoutBillGroup-compatible
  // For simplicity, service expects groups already as bill groups OR as {item_ids, due_date?, discount?}
  // The controller builds full CheckoutBillGroup before calling.

  const rpcPayload = {
    p_clinic_id: input.clinicId,
    p_comanda_id: input.comandaId,
    p_idempotency_key: input.idempotencyKey,
    p_payload_hash: payloadHash,
    p_preview_token: input.previewToken,
    p_mode: input.mode,
    p_created_by_user_id: input.actorUserId ?? null,
    p_groups: input.groups,
    p_stock_outs: input.stockOuts ?? [],
    p_allocations: allocations.map((a) => {
      const posting = resolveSalePaymentPosting({
        paymentMethod: a.payment_method,
        saleDate: paymentSaleDate,
        reason: resolvedSale.reason,
        cashDisposition,
        cashSessionId: a.cash_session_id ?? null,
      });
      return {
        receivable_id: a.receivable_id || null,
        new_group_index: a.new_group_index ?? null,
        amount: a.amount,
        payment_method: a.payment_method,
        cash_session_id: posting.cashSessionId,
        installments: a.installments ?? 1,
        idempotency_key: a.idempotency_key,
        payment_transaction_id: a.payment_transaction_id,
        tendered_amount: a.tendered_amount ?? null,
        notes: a.notes ?? null,
        card_fee_rate_percent: a.card_fee_rate_percent ?? null,
        card_fee_amount: a.card_fee_amount ?? null,
        net_amount: a.net_amount ?? null,
        payment_date: posting.paymentDate,
        effective_payment_date: posting.effectivePaymentDate,
        posting_kind: posting.postingKind,
        correction_reason: posting.correctionReason,
        corrected_by_user_id: posting.postingKind === 'historical_correction' ? input.actorUserId ?? null : null,
      };
    }),
    p_due_date: input.groups[0]?.due_date ?? null,
    p_finance_handoff: input.mode === 'bill_only' && !input.skipFinanceHandoff,
    p_supersede_intent_ids: supersedeIds,
  };

  let rpcData: Record<string, unknown> | null = null;
  try {
    const rpcRes = await supabaseAdmin.rpc('hub_settle_comanda', rpcPayload);
    if (rpcRes.error) {
      const mapped = mapRpcError(rpcRes.error.message);
      if (mapped) {
        if (mapped.code === 'BALANCE_CHANGED') {
          const fresh = await buildComandaSettlementPreview({
            clinicId: input.clinicId,
            comandaId: input.comandaId,
          });
          mapped.details = { preview: fresh };
        }
        throw mapped;
      }
      throw new SettlementError(rpcRes.error.message || 'Falha no settle', 500, 'SETTLE_RPC_FAILED');
    }
    rpcData = rpcRes.data as Record<string, unknown>;
  } catch (e) {
    if (e instanceof SettlementError) throw e;
    const mapped = mapRpcError((e as Error).message);
    if (mapped) throw mapped;
    throw e;
  }

  if (!rpcData || rpcData.ok === false) {
    const mapped = mapRpcError(String(rpcData?.message ?? rpcData?.error ?? ''));
    if (mapped) throw mapped;
    throw new SettlementError('Falha no settle', 500, 'SETTLE_RPC_FAILED', rpcData);
  }

  if (rpcData.replayed === true) {
    return {
      replayed: true,
      settlement_id: String(rpcData.settlement_id ?? input.idempotencyKey),
      receivable_ids: Array.isArray(rpcData.receivable_ids) ? rpcData.receivable_ids.map(String) : [],
      payment_ids: Array.isArray(rpcData.payment_ids) ? rpcData.payment_ids.map(String) : [],
      allocations: Array.isArray(rpcData.allocations)
        ? (rpcData.allocations as SettleComandaResult['allocations'])
        : [],
      comanda: (rpcData.comanda as Record<string, unknown>) ?? {},
    };
  }

  const receivableIds = Array.isArray(rpcData.receivable_ids)
    ? rpcData.receivable_ids.map(String)
    : [];
  const paymentIds = Array.isArray(rpcData.payment_ids) ? rpcData.payment_ids.map(String) : [];

  if (resolvedSale.saleDate && billingOpenItems) {
    await applyCompetenceDateToReceivables({
      clinicId: input.clinicId,
      receivableIds,
      saleDate: resolvedSale.saleDate,
    });
  }

  const { data: comandaFinal } = await supabaseAdmin
    .from('hub_comandas')
    .select('*')
    .eq('id', input.comandaId)
    .single();

  await runEventualEffects({
    clinicId: input.clinicId,
    comandaId: input.comandaId,
    actorUserId: input.actorUserId ?? null,
    receivableIds,
    mode: input.mode,
    comanda: (comandaFinal ?? comandaRow) as Record<string, unknown>,
    openItems: preview.open_items as unknown as Array<Record<string, unknown>>,
  });

  const { data: refreshed } = await supabaseAdmin
    .from('hub_comandas')
    .select('*')
    .eq('id', input.comandaId)
    .single();

  return {
    replayed: false,
    settlement_id: String(rpcData.settlement_id ?? input.idempotencyKey),
    receivable_ids: receivableIds,
    payment_ids: paymentIds,
    allocations: Array.isArray(rpcData.allocations)
      ? (rpcData.allocations as SettleComandaResult['allocations'])
      : [],
    comanda: (refreshed ?? comandaFinal ?? {}) as Record<string, unknown>,
  };
}

/** Garante payment_transaction_id em cada linha de pagamento do formulário. */
export function ensurePaymentTransactionIds(
  payments: Array<Omit<SettlementPaymentLineInput, 'payment_transaction_id'> & { payment_transaction_id?: string }>,
): SettlementPaymentLineInput[] {
  return payments.map((p) => ({
    ...p,
    payment_transaction_id: p.payment_transaction_id || randomUUID(),
  }));
}

/** Cron/heal: comandas com efeitos pendentes há >5 min. */
export async function reconcileSettlementEffects(
  limit = 50,
  opts?: { clinicId?: string },
): Promise<{ processed: number }> {
  const cutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  let q = supabaseAdmin
    .from('hub_comandas')
    .select('id, clinic_id, origin_type, origin_id, guardian_id')
    .not('settlement_effects_pending_at', 'is', null)
    .lte('settlement_effects_pending_at', cutoff)
    .limit(limit);
  if (opts?.clinicId) q = q.eq('clinic_id', opts.clinicId);
  const { data } = await q;
  let processed = 0;
  for (const row of data ?? []) {
    try {
      await runEventualEffects({
        clinicId: String(row.clinic_id),
        comandaId: String(row.id),
        actorUserId: null,
        receivableIds: [],
        mode: 'receive',
        comanda: row as Record<string, unknown>,
        openItems: [],
      });
      processed += 1;
    } catch (e) {
      console.warn('[settle] reconcile failed', row.id, (e as Error).message);
    }
  }
  return { processed };
}
