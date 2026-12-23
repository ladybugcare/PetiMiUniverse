import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { supabaseAdmin } from '../../../config/supabase.js';
import { buildComandaSettlementPreview } from '../comandaSettlementPreview.js';
import { settleComanda, SettlementError } from '../comandaSettlementService.js';
import { isComandaSettleV1Enabled } from '../comandaSettlementTypes.js';
import { assertFinancialWritesEnabled } from '../hubFinancialWritePause.js';
import { assertServiceLinesHaveExecutor } from '../hubCommissionAccrual.js';
import { assertRecebeCreateAccess } from './recebeEntitlements.js';
import { assertNoUnresolvedPaymentForSource } from './recebeSourceOwnership.js';

const OPEN_INTENT_STATUSES = ['open', 'creating', 'creation_unknown'];
const CLOSED_RECEIVABLE_STATUSES = new Set(['cancelled', 'refunded', 'paid']);

export type PrepareComandaReceivablesInput = {
  clinicId: string;
  comandaId: string;
  actorUserId?: string | null;
  saleDate?: string | null;
  saleDateReason?: string | null;
  dueDate?: string | null;
  grouping?: 'all' | 'by_pet';
  tutorItemsGroupIndex?: number | null;
  /** Atualização explícita de um link já existente. */
  forceNew?: boolean;
};

export type PrepareComandaReceivablesResult = {
  receivable_ids: string[];
  billed: boolean;
  reused_open_intent: boolean;
  open_intent: { id: string; channel: string; status: string; amount_cents: number } | null;
};

function deterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex');
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

function todayYmd(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function loadOpenIntent(clinicId: string, comandaId: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, channel, status, amount_cents, provider')
    .eq('clinic_id', clinicId)
    .eq('source_type', 'comanda')
    .eq('source_id', comandaId)
    .in('status', OPEN_INTENT_STATUSES)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (data) return data;

  const { data: expiredMp, error: expiredErr } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, channel, status, amount_cents, provider')
    .eq('clinic_id', clinicId)
    .eq('source_type', 'comanda')
    .eq('source_id', comandaId)
    .eq('provider', 'mercadopago')
    .eq('status', 'expired')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (expiredErr) throw expiredErr;
  return expiredMp;
}

async function loadIntentReceivableIds(clinicId: string, intentId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from('hub_payment_intent_allocations')
    .select('receivable_id, sort_order')
    .eq('clinic_id', clinicId)
    .eq('intent_id', intentId)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return (data || []).map((row) => String(row.receivable_id));
}

async function loadOutstandingReceivableIds(clinicId: string, comandaId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from('hub_receivables')
    .select('id, status, created_at')
    .eq('clinic_id', clinicId)
    .eq('comanda_id', comandaId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data || [])
    .filter((row) => !CLOSED_RECEIVABLE_STATUSES.has(String(row.status)))
    .map((row) => String(row.id));
}

function intentSummary(intent: Record<string, unknown> | null) {
  if (!intent) return null;
  return {
    id: String(intent.id),
    channel: String(intent.channel || 'checkout_link'),
    status: String(intent.status),
    amount_cents: Number(intent.amount_cents || 0),
  };
}

async function billWithLegacyCheckout(input: PrepareComandaReceivablesInput) {
  const { postHubComandaCheckout } = await import('../hubComandasController.js');
  let status = 200;
  let body: Record<string, unknown> = {};
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(payload: Record<string, unknown>) {
      body = payload;
      return this;
    },
  };
  const req = {
    params: { id: input.comandaId },
    body: {
      clinic_id: input.clinicId,
      grouping: input.grouping ?? 'all',
      tutor_items_group_index: input.tutorItemsGroupIndex ?? undefined,
      action: 'leave_pending',
      due_date: input.dueDate || todayYmd(),
      payment_timing: 'on_checkout',
      sale_date: input.saleDate ?? undefined,
      sale_date_reason: input.saleDateReason ?? undefined,
    },
    user: input.actorUserId ? { id: input.actorUserId } : undefined,
    headers: {},
  };
  await postHubComandaCheckout(req as unknown as Request, res as unknown as Response);
  if (status >= 400) {
    throw Object.assign(new Error(String(body.error || 'Não foi possível faturar os itens da comanda')), {
      status,
      code: body.code,
    });
  }
}

async function billOpenItems(input: PrepareComandaReceivablesInput): Promise<boolean> {
  const { getHubComandaDetailPayload, buildSettlementBillGroups } = await import('../hubComandasController.js');
  const detail = await getHubComandaDetailPayload(input.comandaId, input.clinicId, { scope: 'checkout' });
  const comanda = detail.comanda as Record<string, unknown>;
  if (String(comanda.status) !== 'aberta') {
    throw Object.assign(new Error('Comanda não está aberta'), { status: 409, code: 'COMANDA_NOT_OPEN' });
  }
  const openIds = new Set(((detail.open_item_ids as string[]) ?? []).map(String));
  const openItems = ((detail.items as Record<string, unknown>[]) ?? []).filter((item) =>
    openIds.has(String(item.id)),
  );
  if (!openItems.length) return false;

  const executorCheck = await assertServiceLinesHaveExecutor(input.clinicId, openItems);
  if (!executorCheck.ok) {
    throw Object.assign(new Error(executorCheck.message), {
      status: 409,
      code: 'COMMISSION_EXECUTOR_REQUIRED',
    });
  }

  if (!isComandaSettleV1Enabled()) {
    await billWithLegacyCheckout(input);
    return true;
  }

  const preview = await buildComandaSettlementPreview({
    clinicId: input.clinicId,
    comandaId: input.comandaId,
  });
  if (!preview.open_item_ids.length) return false;

  const groups = await buildSettlementBillGroups({
    clinicId: input.clinicId,
    comandaId: input.comandaId,
    detail,
    grouping: input.grouping ?? 'all',
    tutorItemsGroupIndex: input.tutorItemsGroupIndex ?? null,
    dueDate: input.dueDate || todayYmd(),
    userId: input.actorUserId ?? null,
  });
  if (!groups.ok) {
    throw Object.assign(new Error(groups.error), { status: groups.status, code: groups.code });
  }

  const idempotencyKey = deterministicUuid(
    [
      'recebe-prepare',
      input.clinicId,
      input.comandaId,
      preview.preview_token,
      [...preview.open_item_ids].sort().join(','),
      input.saleDate || '',
      input.grouping || 'all',
    ].join(':'),
  );

  try {
    await settleComanda({
      clinicId: input.clinicId,
      comandaId: input.comandaId,
      idempotencyKey,
      mode: 'bill_only',
      previewToken: preview.preview_token,
      expectedBalanceDue: Number(preview.balance_due ?? 0),
      payments: [],
      groups: groups.groups,
      stockOuts: groups.stockOuts,
      actorUserId: input.actorUserId ?? null,
      unitId: (comanda.unit_id as string | null) ?? null,
      saleDate: input.saleDate ?? null,
      saleDateReason: input.saleDateReason ?? null,
      preserveOpenIntents: true,
      skipFinanceHandoff: true,
    });
  } catch (error) {
    if (error instanceof SettlementError && error.code === 'BALANCE_CHANGED') {
      const remaining = await getHubComandaDetailPayload(input.comandaId, input.clinicId, { scope: 'checkout' });
      if (((remaining.open_item_ids as string[]) ?? []).length === 0) return false;
    }
    throw error;
  }
  return true;
}

/**
 * Garante os recebíveis da comanda antes de gerar link ou QR.
 * Fatura apenas itens ainda não faturados, sem registrar pagamento.
 * Se já existe cobrança integrada em aberto, mantém os recebíveis e o valor dessa cobrança.
 */
export async function prepareComandaReceivablesForRecebe(
  input: PrepareComandaReceivablesInput,
): Promise<PrepareComandaReceivablesResult> {
  await assertRecebeCreateAccess(input.clinicId);
  await assertFinancialWritesEnabled();

  const { data: comanda, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, status')
    .eq('id', input.comandaId)
    .eq('clinic_id', input.clinicId)
    .maybeSingle();
  if (error) throw error;
  if (!comanda) {
    throw Object.assign(new Error('Comanda não encontrada'), { status: 404, code: 'NOT_FOUND' });
  }

  await assertNoUnresolvedPaymentForSource({
    clinicId: input.clinicId,
    sourceType: 'comanda',
    sourceId: input.comandaId,
  });

  const openIntent = await loadOpenIntent(input.clinicId, input.comandaId);
  const keepExistingCharge =
    Boolean(openIntent) &&
    (String(openIntent?.channel) === 'infinite_tap' || input.forceNew !== true);

  if (openIntent && keepExistingCharge) {
    const linked = await loadIntentReceivableIds(input.clinicId, String(openIntent.id));
    const receivableIds = linked.length
      ? linked
      : await loadOutstandingReceivableIds(input.clinicId, input.comandaId);
    return {
      receivable_ids: receivableIds,
      billed: false,
      reused_open_intent: true,
      open_intent: intentSummary(openIntent),
    };
  }

  let billed = false;
  if (String(comanda.status) === 'aberta') {
    billed = await billOpenItems(input);
  }

  const receivableIds = await loadOutstandingReceivableIds(input.clinicId, input.comandaId);
  if (!receivableIds.length) {
    throw Object.assign(
      new Error('Não foi possível obter um recebível para gerar a cobrança. Confira se a comanda tem itens cobráveis.'),
      { status: 409, code: 'RECEBE_NO_RECEIVABLE' },
    );
  }

  return {
    receivable_ids: receivableIds,
    billed,
    reused_open_intent: false,
    open_intent: intentSummary(await loadOpenIntent(input.clinicId, input.comandaId)),
  };
}
