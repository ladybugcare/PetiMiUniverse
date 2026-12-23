/**
 * Preview server-side do settle: breakdown por recebível + itens abertos + preview_token.
 * Usa o mesmo critério de saldo de computeComandaBalancePayload (sem duplicar a fórmula
 * de business — chama helpers compartilhados de comandaFinanceHandoff).
 */

import { createHash } from 'crypto';
import { supabaseAdmin } from '../../config/supabase.js';
import {
  computeConsumedHeaderDiscountForReceivables,
  floorConsumedHeaderDiscountForLegacyBackfill,
  openLinesHeaderDiscount,
  computeBalanceDueFromParts,
  type ReceivableHeaderDiscountSource,
} from './comandaFinanceHandoff.js';
import {
  receivableBillsComandaItem,
  receivableListableOnComanda,
  receivableResidualCountsTowardBalance,
  isFinancialCancelWithoutReturn,
} from './hubReceivableCancelCoverage.js';
import {
  BALANCE_EPSILON,
  isComandaSettleV1Enabled,
  round2,
  type ComandaSettlementPreview,
  type SettlementActivePaymentLink,
  type SettlementDesiredOriginLine,
  type SettlementOriginDivergence,
  type SettlementOpenItemPreview,
  type SettlementReceivablePreview,
} from './comandaSettlementTypes.js';

function roundMoney2(n: number): number {
  return round2(n);
}

/** Hash TS espelhando a ideia do SQL hub_comanda_settlement_state_hash (conteúdo, não saldo). */
export function computeSettlementPreviewToken(parts: {
  comanda: Record<string, unknown>;
  items: Array<Record<string, unknown>>;
  receivables: Array<Record<string, unknown>>;
  lines: Array<Record<string, unknown>>;
  payments: Array<Record<string, unknown>>;
}): string {
  const stable = JSON.stringify({
    c: [
      parts.comanda.id,
      parts.comanda.status,
      Number(parts.comanda.discount_amount ?? 0),
      Number(parts.comanda.total_amount ?? 0),
    ],
    i: [...parts.items]
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((it) => [
        it.id,
        Number(it.quantity ?? 0),
        Number(it.unit_amount ?? 0),
        Number(it.line_total ?? 0),
        it.origin_type ?? null,
        it.origin_id ?? null,
        it.pet_id ?? null,
        it.package_balance_id ?? null,
      ]),
    r: [...parts.receivables]
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((r) => [
        r.id,
        r.status,
        Number(r.final_amount ?? 0),
        Number(r.returned_amount ?? 0),
        r.cancel_rebill ?? null,
        r.parent_receivable_id ?? null,
        Number(r.header_discount_applied ?? 0),
      ]),
    l: [...parts.lines]
      .sort((a, b) =>
        `${a.receivable_id}:${a.comanda_item_id}`.localeCompare(`${b.receivable_id}:${b.comanda_item_id}`),
      )
      .map((l) => [l.receivable_id, l.comanda_item_id, Number(l.line_total ?? 0)]),
    p: [...parts.payments]
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((p) => [p.id, p.status, Number(p.amount ?? 0)]),
  });
  return createHash('sha256').update(stable, 'utf8').digest('hex');
}

import { computeOriginDivergence } from './comandaSettlementOriginDivergence.js';
export { computeOriginDivergence };

async function loadActivePaymentLink(
  clinicId: string,
  comandaId: string,
): Promise<SettlementActivePaymentLink | null> {
  const { data } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, channel, checkout_url, amount_cents, valid_until, status, provider')
    .eq('clinic_id', clinicId)
    .eq('source_type', 'comanda')
    .eq('source_id', comandaId)
    .in('status', ['open', 'creating', 'creation_unknown'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (data) {
    return {
      intent_id: String(data.id),
      checkout_url: (data.checkout_url as string | null) ?? null,
      amount_cents: Number(data.amount_cents ?? 0),
      valid_until: (data.valid_until as string | null) ?? null,
      status: String(data.status),
      channel: String(data.channel || 'checkout_link'),
      provider: (data.provider as string | null) ?? null,
    };
  }
  const { findUnresolvedMercadoPagoIntentForComanda } = await import('./recebe/recebeMercadoPagoIntegrity.js');
  const mercadoPago = await findUnresolvedMercadoPagoIntentForComanda({ clinicId, comandaId });
  if (!mercadoPago) return null;
  return {
    intent_id: String(mercadoPago.id),
    checkout_url: (mercadoPago.checkout_url as string | null) ?? null,
    amount_cents: Number(mercadoPago.amount_cents ?? 0),
    valid_until: (mercadoPago.valid_until as string | null) ?? null,
    status: String(mercadoPago.status),
    channel: String(mercadoPago.channel || 'checkout_link'),
    provider: 'mercadopago',
  };
}

/**
 * Monta o preview completo. Opcionalmente valida origin_in_sync se desiredOpenOriginKeys for passado
 * (conjunto de `origin_type:origin_id` esperados ainda não faturados).
 */
export async function buildComandaSettlementPreview(opts: {
  clinicId: string;
  comandaId: string;
  /** Chaves de origem desejadas ainda abertas (do snapshot). Null = pular check. */
  desiredOpenOriginKeys?: Set<string> | null;
  /**
   * Linhas desejadas do snapshot da origem (opcional). Quando presentes, o preview:
   *  - deriva desiredOpenOriginKeys (se não informado) ignorando origens já faturadas;
   *  - preenche `origin_divergence` (aviso não bloqueante).
   */
  desiredOriginLines?: SettlementDesiredOriginLine[] | null;
  /** Quando a origem ainda está sendo montada, o preview local corre em paralelo. */
  desiredOriginLinesPromise?: Promise<SettlementDesiredOriginLine[] | null>;
}): Promise<ComandaSettlementPreview> {
  const { clinicId, comandaId } = opts;

  const [
    { data: comanda, error: cErr },
    { data: items, error: iErr },
    { data: lineRows },
    { data: recsRaw },
  ] = await Promise.all([
    supabaseAdmin
      .from('hub_comandas')
      .select('*')
      .eq('id', comandaId)
      .eq('clinic_id', clinicId)
      .maybeSingle(),
    supabaseAdmin
      .from('hub_comanda_items')
      .select('*')
      .eq('comanda_id', comandaId)
      .order('sort_order', { ascending: true }),
    supabaseAdmin
      .from('hub_receivable_lines')
      .select(
        'id, comanda_item_id, receivable_id, description, quantity, unit_sale_amount, line_total, pet_id',
      )
      .eq('comanda_id', comandaId),
    supabaseAdmin
      .from('hub_receivables')
      .select(
        'id, original_amount, final_amount, net_amount_at_sale, status, returned_amount, cancel_rebill, parent_receivable_id, header_discount_applied, created_at, due_date',
      )
      .eq('comanda_id', comandaId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null),
  ]);
  if (cErr) throw new Error(cErr.message);
  if (!comanda) {
    throw Object.assign(new Error('NOT_FOUND'), { status: 404 });
  }
  if (iErr) throw new Error(iErr.message);

  const recs = (recsRaw ?? []) as Array<Record<string, unknown>>;
  const recIds = recs.map((r) => String(r.id));

  const [{ data: paysRaw }, { data: adjRows }] = await Promise.all([
    recIds.length
      ? supabaseAdmin
          .from('hub_payments')
          .select('id, receivable_id, amount, status')
          .in('receivable_id', recIds)
      : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
    recIds.length
      ? supabaseAdmin
          .from('hub_financial_adjustments')
          .select('receivable_id, amount, payment_id, adjustment_type')
          .in('receivable_id', recIds)
      : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
  ]);

  const payments = (paysRaw ?? []) as Array<Record<string, unknown>>;
  const lines = (lineRows ?? []) as Array<Record<string, unknown>>;
  const allItems = (items ?? []) as Array<Record<string, unknown>>;
  const adjustments = (adjRows ?? []) as Array<Record<string, unknown>>;
  const preview_token = computeSettlementPreviewToken({
    comanda: comanda as Record<string, unknown>,
    items: allItems,
    receivables: recs,
    lines,
    payments: payments.filter((p) => String(p.status) === 'posted'),
  });
  const hashPromise = (async () => {
    try {
      const { data: hashData, error: hashErr } = await supabaseAdmin.rpc(
        'hub_comanda_settlement_state_hash',
        { p_clinic_id: clinicId, p_comanda_id: comandaId },
      );
      if (!hashErr && typeof hashData === 'string' && hashData.length > 0) {
        return hashData;
      }
    } catch {
      // RPC ainda não aplicada — usa hash TS
    }
    return preview_token;
  })();
  const paymentLinkPromise = loadActivePaymentLink(clinicId, comandaId);

  const billsItemByRecId = new Map<string, boolean>();
  const listableRecById = new Map<string, boolean>();
  for (const r of recs) {
    const id = String(r.id);
    billsItemByRecId.set(id, receivableBillsComandaItem(r));
    listableRecById.set(id, receivableListableOnComanda(r));
  }

  const invoicedItemIds = new Set<string>();
  for (const row of lines) {
    const cid = row.comanda_item_id as string | null;
    const rid = String(row.receivable_id);
    if (cid && billsItemByRecId.get(rid)) invoicedItemIds.add(cid);
  }

  const openItems = allItems.filter((it) => !invoicedItemIds.has(String(it.id)));
  const openItemIds = openItems.map((it) => String(it.id));
  const openLinesTotal = roundMoney2(
    openItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0),
  );
  const allLinesTotal = roundMoney2(
    allItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0),
  );
  const headerDiscount = Number(comanda.discount_amount ?? 0);

  // Ajustes manuais por recebível (para consumed header discount)
  const manualNonReturnAdjByRec = new Map<string, number>();
  const adjustmentsByRec = new Map<string, Array<Record<string, unknown>>>();
  for (const a of adjustments) {
    const rid = String(a.receivable_id ?? '');
    if (!rid) continue;
    if (!adjustmentsByRec.has(rid)) adjustmentsByRec.set(rid, []);
    adjustmentsByRec.get(rid)!.push(a);
  }
  for (const [rid, rows] of adjustmentsByRec) {
    const manual = roundMoney2(
      rows
        .filter((row) =>
          ['discount', 'credit', 'manual_adjustment'].includes(String(row.adjustment_type ?? '')),
        )
        .reduce((s, row) => s + Number(row.amount ?? 0), 0),
    );
    if (manual > 0) manualNonReturnAdjByRec.set(rid, manual);
  }

  const receivablesPreview: SettlementReceivablePreview[] = [];
  let receivableResidual = 0;
  let paidNetTotal = 0;
  let netTotal = 0;

  for (const r of recs) {
    if (isFinancialCancelWithoutReturn(r)) continue;
    if (!listableRecById.get(String(r.id))) continue;

    const rid = String(r.id);
    const fa = Number(r.final_amount ?? 0);
    netTotal = roundMoney2(netTotal + fa);

    const pays = payments.filter((p) => String(p.receivable_id) === rid && String(p.status) === 'posted');
    const postedRec = roundMoney2(pays.reduce((s, p) => s + Number(p.amount ?? 0), 0));

    const lineRefundsRec = roundMoney2(
      (adjustmentsByRec.get(rid) ?? [])
        .filter((row) => String(row.adjustment_type ?? '') === 'refund' && row.payment_id == null)
        .reduce((s, row) => s + Number(row.amount ?? 0), 0),
    );
    const netPaidRec = roundMoney2(Math.max(0, postedRec - lineRefundsRec));
    paidNetTotal = roundMoney2(paidNetTotal + netPaidRec);
    const balanceAmount = receivableResidualCountsTowardBalance(r)
      ? roundMoney2(Math.max(0, fa - netPaidRec))
      : 0;
    if (balanceAmount > 0) receivableResidual = roundMoney2(receivableResidual + balanceAmount);

    const recLines = lines
      .filter((l) => String(l.receivable_id) === rid)
      .map((l) => ({
        id: String(l.id ?? `${rid}:${l.comanda_item_id}`),
        description: String(l.description ?? ''),
        quantity: Number(l.quantity ?? 1),
        unit_amount: Number(l.unit_sale_amount ?? 0),
        line_total: Number(l.line_total ?? 0),
        pet_id: (l.pet_id as string | null) ?? null,
        comanda_item_id: (l.comanda_item_id as string | null) ?? null,
      }));

    receivablesPreview.push({
      receivable_id: rid,
      created_at: (r.created_at as string | null) ?? null,
      due_date: (r.due_date as string | null) ?? null,
      status: String(r.status ?? ''),
      original_amount: Number(r.original_amount ?? fa),
      final_amount: fa,
      paid_amount: netPaidRec,
      balance_amount: balanceAmount,
      lines: recLines,
    });
  }

  // Ordena FIFO (created_at, id)
  receivablesPreview.sort((a, b) => {
    const ta = a.created_at ? Date.parse(a.created_at) : 0;
    const tb = b.created_at ? Date.parse(b.created_at) : 0;
    if (ta !== tb) return ta - tb;
    return a.receivable_id.localeCompare(b.receivable_id);
  });

  const consumedHeaderDiscount = floorConsumedHeaderDiscountForLegacyBackfill({
    consumedFromReceivables: computeConsumedHeaderDiscountForReceivables(
      recs as ReceivableHeaderDiscountSource[],
      manualNonReturnAdjByRec,
    ),
    headerDiscount,
    receivables: recs as ReceivableHeaderDiscountSource[],
    invoicedLinesTotal: roundMoney2(Math.max(0, allLinesTotal - openLinesTotal)),
  });

  const openHeaderDisc = openLinesHeaderDiscount({
    openLinesTotal,
    allLinesTotal,
    headerDiscount,
    openItemsCount: openItemIds.length,
    allItemsCount: allItems.length,
    consumedHeaderDiscount,
  });
  const openNet = roundMoney2(Math.max(0, openLinesTotal - openHeaderDisc));

  const balance_due = computeBalanceDueFromParts({
    openLinesTotal,
    allLinesTotal,
    headerDiscount,
    openItemsCount: openItemIds.length,
    allItemsCount: allItems.length,
    receivableResidual,
    consumedHeaderDiscount,
  });

  const openItemsPreview: SettlementOpenItemPreview[] = openItems.map((it) => ({
    id: String(it.id),
    description: String(it.description ?? ''),
    quantity: Number(it.quantity ?? 1),
    unit_amount: Number(it.unit_amount ?? 0),
    line_total: Number(it.line_total ?? 0),
    pet_id: (it.pet_id as string | null) ?? null,
    origin_type: (it.origin_type as string | null) ?? null,
    origin_id: (it.origin_id as string | null) ?? null,
    item_kind: (it.item_kind as string | null) ?? null,
  }));

  const invoicedOriginKeys = new Set<string>();
  for (const it of allItems) {
    if (!invoicedItemIds.has(String(it.id))) continue;
    const ot = it.origin_type as string | null;
    const oid = it.origin_id as string | null;
    if (ot && oid && ot !== 'manual') invoicedOriginKeys.add(`${ot}:${oid}`);
  }

  const desiredOriginLines =
    opts.desiredOriginLines ??
    (opts.desiredOriginLinesPromise ? await opts.desiredOriginLinesPromise : null);

  let desiredOpenOriginKeys = opts.desiredOpenOriginKeys ?? null;
  if (!desiredOpenOriginKeys && desiredOriginLines) {
    desiredOpenOriginKeys = new Set<string>();
    for (const row of desiredOriginLines) {
      if (!row.origin_type || !row.origin_id || row.origin_type === 'manual') continue;
      const key = `${row.origin_type}:${row.origin_id}`;
      if (!invoicedOriginKeys.has(key)) desiredOpenOriginKeys.add(key);
    }
  }

  let originInSync = true;
  if (desiredOpenOriginKeys) {
    const currentKeys = new Set<string>();
    for (const it of openItems) {
      const ot = it.origin_type as string | null;
      const oid = it.origin_id as string | null;
      // Linhas de ajuste (ex.: diária extra) são geradas pelo sync e não existem no snapshot base.
      if (ot && oid && ot !== 'manual' && !ot.endsWith('_adjustment')) currentKeys.add(`${ot}:${oid}`);
    }
    for (const k of desiredOpenOriginKeys) {
      if (!currentKeys.has(k)) {
        originInSync = false;
        break;
      }
    }
    if (originInSync) {
      for (const k of currentKeys) {
        if (!desiredOpenOriginKeys.has(k)) {
          originInSync = false;
          break;
        }
      }
    }
  }

  const originDivergence = desiredOriginLines
    ? computeOriginDivergence({
        items: allItems,
        invoicedItemIds,
        desiredLines: desiredOriginLines,
      })
    : [];

  const [sqlToken, active_payment_link] = await Promise.all([hashPromise, paymentLinkPromise]);

  const activeReceivableIds = receivablesPreview
    .filter((r) => r.balance_amount > BALANCE_EPSILON)
    .map((r) => r.receivable_id);

  const residualOpen = receivablesPreview.some((r) => r.balance_amount > BALANCE_EPSILON);
  const allow_by_pet = !residualOpen && openItemIds.length > 0;

  return {
    comanda_id: comandaId,
    clinic_id: clinicId,
    balance_due,
    open_net: openNet,
    header_discount_on_open: openHeaderDisc,
    receivables: receivablesPreview,
    open_items: openItemsPreview,
    open_item_ids: openItemIds,
    active_receivable_ids: activeReceivableIds,
    preview_token: sqlToken,
    allow_by_pet,
    origin_in_sync: originInSync,
    ...(originDivergence.length > 0 ? { origin_divergence: originDivergence } : {}),
    settle_available: isComandaSettleV1Enabled(),
    active_payment_link,
    paid_total: paidNetTotal,
    total_amount: Number(comanda.total_amount ?? 0),
    net_total: roundMoney2(netTotal + openNet),
  };
}
