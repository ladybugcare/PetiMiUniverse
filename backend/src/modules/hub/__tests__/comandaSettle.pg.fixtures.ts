/**
 * Fixtures isoladas para IT real de settle (G-04).
 * Prefixo de notas/origin: settle_qa_* — cleanup por clinic + marker.
 */

import { createHash, randomUUID } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

export const QA_CLINIC_ID = 'd1a0a111-1111-4111-8111-111111111111';
export const QA_UNIT_ID = '3ed9bfaa-e528-4e0b-ae15-d843c4309b98';
export const QA_GUARDIAN_ID = '510a57d2-82e5-4a55-b347-c92f939c09c0'; // Ana Souza
export const SETTLE_QA_MARKER = 'settle_qa_g04';

export type SettleQaComanda = {
  comandaId: string;
  itemIds: string[];
  guardianId: string;
  unitId: string;
  clinicId: string;
};

export function canonicalPayloadHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function sqlStateHash(
  sb: SupabaseClient,
  clinicId: string,
  comandaId: string,
): Promise<string> {
  const { data, error } = await sb.rpc('hub_comanda_settlement_state_hash', {
    p_clinic_id: clinicId,
    p_comanda_id: comandaId,
  });
  if (error) throw new Error(`state_hash: ${error.message}`);
  return String(data);
}

/** Comanda aberta + N itens de serviço (sem pacote). */
export async function createOpenComandaWithItems(
  sb: SupabaseClient,
  opts: {
    descriptions: Array<{ description: string; amount: number }>;
    notes?: string;
  },
): Promise<SettleQaComanda> {
  const comandaId = randomUUID();
  const subtotal = opts.descriptions.reduce((s, d) => s + d.amount, 0);
  const { error: cErr } = await sb.from('hub_comandas').insert({
    id: comandaId,
    clinic_id: QA_CLINIC_ID,
    unit_id: QA_UNIT_ID,
    guardian_id: QA_GUARDIAN_ID,
    origin_type: 'manual',
    origin_id: null,
    status: 'aberta',
    subtotal_amount: subtotal,
    discount_amount: 0,
    total_amount: subtotal,
    notes: opts.notes ?? SETTLE_QA_MARKER,
    financial_status: 'open',
  });
  if (cErr) throw new Error(`insert comanda: ${cErr.message}`);

  const itemIds: string[] = [];
  for (let i = 0; i < opts.descriptions.length; i++) {
    const d = opts.descriptions[i];
    const itemId = randomUUID();
    itemIds.push(itemId);
    const { error: iErr } = await sb.from('hub_comanda_items').insert({
      id: itemId,
      clinic_id: QA_CLINIC_ID,
      comanda_id: comandaId,
      item_kind: 'service',
      description: d.description,
      quantity: 1,
      unit_amount: d.amount,
      discount_amount: 0,
      line_total: d.amount,
      sort_order: i,
      origin_type: 'manual',
      origin_id: null,
    });
    if (iErr) throw new Error(`insert item: ${iErr.message}`);
  }

  return {
    comandaId,
    itemIds,
    guardianId: QA_GUARDIAN_ID,
    unitId: QA_UNIT_ID,
    clinicId: QA_CLINIC_ID,
  };
}

/** Recebível residual já existente (pago parcial) ligado a itens faturados. */
export async function billItemsAsPendingReceivable(
  sb: SupabaseClient,
  fixture: SettleQaComanda,
  itemIds: string[],
  opts?: { payAmount?: number },
): Promise<{ receivableId: string; finalAmount: number }> {
  const { data: items, error } = await sb
    .from('hub_comanda_items')
    .select('*')
    .in('id', itemIds);
  if (error) throw new Error(error.message);
  const rows = items ?? [];
  const finalAmount = rows.reduce((s, it) => s + Number(it.line_total ?? 0), 0);
  const sourceId = randomUUID();
  const group = {
    source_id: sourceId,
    unit_id: fixture.unitId,
    guardian_id: fixture.guardianId,
    original_amount: finalAmount,
    final_amount: finalAmount,
    header_discount_applied: 0,
    due_date: null,
    lines: rows.map((it, sort) => ({
      comanda_item_id: it.id,
      pet_id: it.pet_id,
      line_kind: 'manual',
      source_line_id: null,
      hub_service_type_id: null,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: it.description,
      quantity: Number(it.quantity ?? 1),
      unit_sale_amount: Number(it.unit_amount ?? 0),
      unit_cost_amount: 0,
      line_total: Number(it.line_total ?? 0),
      sort_order: sort,
    })),
  };

  const { data: bill, error: bErr } = await sb.rpc('hub_checkout_comanda_bill', {
    p_clinic_id: fixture.clinicId,
    p_comanda_id: fixture.comandaId,
    p_created_by_user_id: null,
    p_groups: [group],
    p_stock_outs: [],
  });
  if (bErr) throw new Error(`bill: ${bErr.message}`);
  const receivableIds = (bill as { receivable_ids?: string[] })?.receivable_ids ?? [];
  const receivableId = String(receivableIds[0]);
  if (!receivableId) throw new Error('bill sem receivable_id');

  if (opts?.payAmount && opts.payAmount > 0) {
    const { error: pErr } = await sb.rpc('hub_post_payment', {
      p_clinic_id: fixture.clinicId,
      p_receivable_id: receivableId,
      p_amount: opts.payAmount,
      p_payment_method: 'pix',
      p_created_by_user_id: null,
      p_cash_session_id: null,
      p_installments: 1,
      p_payment_date: new Date().toISOString(),
      p_effective_payment_date: null,
      p_notes: SETTLE_QA_MARKER,
      p_idempotency_key: randomUUID(),
      p_tendered_amount: null,
      p_change_amount: null,
      p_posting_kind: 'operational',
      p_payment_timing: 'on_checkout',
      p_correction_reason: null,
      p_corrected_by_user_id: null,
      p_card_fee_rate_percent: null,
      p_card_fee_amount: null,
      p_net_amount: null,
    });
    if (pErr) throw new Error(`partial pay: ${pErr.message}`);
  }

  return { receivableId, finalAmount };
}

export function buildBillGroupForItems(
  fixture: SettleQaComanda,
  items: Array<Record<string, unknown>>,
): Record<string, unknown> {
  const finalAmount = items.reduce((s, it) => s + Number(it.line_total ?? 0), 0);
  return {
    source_id: randomUUID(),
    unit_id: fixture.unitId,
    guardian_id: fixture.guardianId,
    original_amount: finalAmount,
    final_amount: finalAmount,
    header_discount_applied: 0,
    due_date: null,
    lines: items.map((it, sort) => ({
      comanda_item_id: it.id,
      pet_id: it.pet_id ?? null,
      line_kind: 'manual',
      source_line_id: null,
      hub_service_type_id: null,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: it.description,
      quantity: Number(it.quantity ?? 1),
      unit_sale_amount: Number(it.unit_amount ?? 0),
      unit_cost_amount: 0,
      line_total: Number(it.line_total ?? 0),
      sort_order: sort,
    })),
  };
}

export async function callSettleRpc(
  sb: SupabaseClient,
  args: {
    clinicId: string;
    comandaId: string;
    idempotencyKey: string;
    payloadHash: string;
    previewToken: string;
    mode: 'receive' | 'bill_only';
    groups: unknown[];
    allocations: unknown[];
    supersedeIntentIds?: string[];
  },
) {
  return sb.rpc('hub_settle_comanda', {
    p_clinic_id: args.clinicId,
    p_comanda_id: args.comandaId,
    p_idempotency_key: args.idempotencyKey,
    p_payload_hash: args.payloadHash,
    p_preview_token: args.previewToken,
    p_mode: args.mode,
    p_created_by_user_id: null,
    p_groups: args.groups,
    p_stock_outs: [],
    p_allocations: args.allocations,
    p_due_date: null,
    p_finance_handoff: args.mode === 'bill_only',
    p_supersede_intent_ids: args.supersedeIntentIds ?? [],
  });
}

export const QA_PACKAGE_ID = '7aef1a81-a1a3-4cfb-a941-2e41315cbab9'; // Pacote 4 Banhos (clínica QA)

export async function callApplyItemsRpc(
  sb: SupabaseClient,
  args: {
    clinicId: string;
    comandaId: string;
    idempotencyKey: string;
    payloadHash: string;
    deleteIds?: string[];
    upserts?: Array<Record<string, unknown>>;
  },
) {
  return sb.rpc('hub_apply_comanda_items_change', {
    p_clinic_id: args.clinicId,
    p_comanda_id: args.comandaId,
    p_idempotency_key: args.idempotencyKey,
    p_payload_hash: args.payloadHash,
    p_delete_ids: args.deleteIds ?? [],
    p_upserts: args.upserts ?? [],
    p_expected_state_hash: null,
    p_actor_user_id: null,
  });
}

/** Saldo de pacote isolado (1 sessão) para anti double-spend. */
export async function createPackageBalanceWithOneSession(
  sb: SupabaseClient,
  opts?: { packageId?: string },
): Promise<{ balanceId: string; packageId: string }> {
  const packageId = opts?.packageId ?? QA_PACKAGE_ID;
  const balanceId = randomUUID();
  const { error } = await sb.from('hub_customer_package_balances').insert({
    id: balanceId,
    clinic_id: QA_CLINIC_ID,
    guardian_id: QA_GUARDIAN_ID,
    pet_id: null,
    package_id: packageId,
    sessions_remaining: 1,
    sessions_total: 1,
    status: 'active',
  });
  if (error) throw new Error(`package balance: ${error.message}`);
  return { balanceId, packageId };
}

export async function attachPackageBalanceToItem(
  sb: SupabaseClient,
  itemId: string,
  balanceId: string,
) {
  const { error } = await sb
    .from('hub_comanda_items')
    .update({ package_balance_id: balanceId, unit_amount: 0, line_total: 0, discount_amount: 0 })
    .eq('id', itemId);
  if (error) throw new Error(`attach package: ${error.message}`);
}

/** Crédito tutor isolado (direction=in). Cleanup remove movements com notes marker. */
export async function grantGuardianCredit(
  sb: SupabaseClient,
  amount: number,
): Promise<{ movementId: string }> {
  const movementId = randomUUID();
  const { error } = await sb.from('hub_customer_credit_movements').insert({
    id: movementId,
    clinic_id: QA_CLINIC_ID,
    guardian_id: QA_GUARDIAN_ID,
    direction: 'in',
    amount,
    reason: `${SETTLE_QA_MARKER}:grant`,
    notes: SETTLE_QA_MARKER,
    payment_method: null,
  });
  if (error) throw new Error(`credit grant: ${error.message}`);
  return { movementId };
}

export async function guardianCreditBalance(sb: SupabaseClient): Promise<number> {
  const { data, error } = await sb
    .from('hub_customer_credit_movements')
    .select('direction, amount')
    .eq('clinic_id', QA_CLINIC_ID)
    .eq('guardian_id', QA_GUARDIAN_ID);
  if (error) throw new Error(error.message);
  return Math.round(
    (data ?? []).reduce((s, row) => {
      const amt = Number(row.amount ?? 0);
      return s + (row.direction === 'in' ? amt : -amt);
    }, 0) * 100,
  ) / 100;
}

/** Remove artefatos da rodada (melhor esforço; não toca dados reais de produto). */
export async function cleanupSettleQa(sb: SupabaseClient, comandaIds: string[]) {
  if (!comandaIds.length) return;
  const { data: items } = await sb
    .from('hub_comanda_items')
    .select('id, package_balance_id')
    .in('comanda_id', comandaIds);
  const itemIds = (items ?? []).map((r) => r.id as string);
  const balanceIds = [
    ...new Set(
      (items ?? [])
        .map((r) => (r.package_balance_id == null ? null : String(r.package_balance_id)))
        .filter((x): x is string => Boolean(x)),
    ),
  ];
  if (itemIds.length) {
    await sb.from('hub_package_redemptions').delete().in('comanda_item_id', itemIds);
  }
  const { data: recs } = await sb
    .from('hub_receivables')
    .select('id')
    .in('comanda_id', comandaIds);
  const recIds = (recs ?? []).map((r) => r.id as string);
  if (recIds.length) {
    await sb.from('hub_customer_credit_movements').delete().in('receivable_id', recIds);
    await sb.from('hub_payments').delete().in('receivable_id', recIds);
    await sb.from('hub_receivable_lines').delete().in('receivable_id', recIds);
    await sb.from('hub_financial_adjustments').delete().in('receivable_id', recIds);
    await sb.from('hub_receivables').delete().in('id', recIds);
  }
  await sb.from('hub_customer_credit_movements').delete().in('comanda_id', comandaIds);
  await sb.from('hub_financial_idempotency_requests').delete().in('resource_id', comandaIds);
  await sb.from('hub_comanda_items').delete().in('comanda_id', comandaIds);
  await sb.from('hub_payment_intents').delete().eq('clinic_id', QA_CLINIC_ID).in('source_id', comandaIds);
  await sb.from('hub_comandas').delete().in('id', comandaIds);
  if (balanceIds.length) {
    await sb.from('hub_package_redemptions').delete().in('balance_id', balanceIds);
    await sb.from('hub_customer_package_balances').delete().in('id', balanceIds);
  }
  await sb
    .from('hub_customer_credit_movements')
    .delete()
    .eq('clinic_id', QA_CLINIC_ID)
    .eq('guardian_id', QA_GUARDIAN_ID)
    .ilike('notes', `%${SETTLE_QA_MARKER}%`);
  await sb
    .from('hub_customer_credit_movements')
    .delete()
    .eq('clinic_id', QA_CLINIC_ID)
    .eq('guardian_id', QA_GUARDIAN_ID)
    .ilike('reason', `%${SETTLE_QA_MARKER}%`);
}
