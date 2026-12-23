import { supabaseAdmin } from '../../../config/supabase.js';

export const MERCADO_PAGO_UNRESOLVED_STATUSES = [
  'draft',
  'creating',
  'creation_unknown',
  'open',
  'expired',
] as const;

const UNRESOLVED = new Set<string>(MERCADO_PAGO_UNRESOLVED_STATUSES);

export function mercadoPagoIntentStillPayable(intent: {
  provider?: unknown;
  status?: unknown;
}): boolean {
  return String(intent.provider) === 'mercadopago' && UNRESOLVED.has(String(intent.status));
}

async function intentIdsForReceivable(clinicId: string, receivableId: string): Promise<string[]> {
  const ids = new Set<string>();
  const { data: allocations, error: allocErr } = await supabaseAdmin
    .from('hub_payment_intent_allocations')
    .select('intent_id')
    .eq('clinic_id', clinicId)
    .eq('receivable_id', receivableId);
  if (allocErr) throw allocErr;
  for (const row of allocations || []) ids.add(String(row.intent_id));

  const { data: receivable, error: recErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('id, comanda_id')
    .eq('clinic_id', clinicId)
    .eq('id', receivableId)
    .maybeSingle();
  if (recErr) throw recErr;

  if (receivable?.comanda_id) {
    const { data: comandaIntents, error } = await supabaseAdmin
      .from('hub_payment_intents')
      .select('id')
      .eq('clinic_id', clinicId)
      .eq('source_type', 'comanda')
      .eq('source_id', receivable.comanda_id);
    if (error) throw error;
    for (const row of comandaIntents || []) ids.add(String(row.id));
  }

  const { data: bundleItems, error: bundleErr } = await supabaseAdmin
    .from('hub_charge_bundle_items')
    .select('bundle_id')
    .eq('receivable_id', receivableId);
  if (bundleErr) throw bundleErr;
  const bundleIds = [...new Set((bundleItems || []).map((row) => String(row.bundle_id)).filter(Boolean))];
  if (bundleIds.length) {
    const { data: bundleIntents, error } = await supabaseAdmin
      .from('hub_payment_intents')
      .select('id')
      .eq('clinic_id', clinicId)
      .eq('source_type', 'charge_bundle')
      .in('source_id', bundleIds);
    if (error) throw error;
    for (const row of bundleIntents || []) ids.add(String(row.id));
  }

  return [...ids];
}

export async function findUnresolvedMercadoPagoIntentForReceivable(opts: {
  clinicId: string;
  receivableId: string;
}) {
  const ids = await intentIdsForReceivable(opts.clinicId, opts.receivableId);
  if (!ids.length) return null;
  const { data, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, status, provider, source_type, source_id, amount_cents, checkout_url, valid_until, channel')
    .eq('clinic_id', opts.clinicId)
    .eq('provider', 'mercadopago')
    .in('id', ids)
    .in('status', [...MERCADO_PAGO_UNRESOLVED_STATUSES])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function findUnresolvedMercadoPagoIntentForComanda(opts: {
  clinicId: string;
  comandaId: string;
}) {
  const { data, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, status, provider, amount_cents, checkout_url, valid_until, channel')
    .eq('clinic_id', opts.clinicId)
    .eq('source_type', 'comanda')
    .eq('source_id', opts.comandaId)
    .eq('provider', 'mercadopago')
    .in('status', [...MERCADO_PAGO_UNRESOLVED_STATUSES])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (data) return data;

  const { data: receivables, error: recErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('id')
    .eq('clinic_id', opts.clinicId)
    .eq('comanda_id', opts.comandaId);
  if (recErr) throw recErr;
  for (const receivable of receivables || []) {
    const found = await findUnresolvedMercadoPagoIntentForReceivable({
      clinicId: opts.clinicId,
      receivableId: String(receivable.id),
    });
    if (found) return found;
  }
  return null;
}

export async function assertNoUnresolvedMercadoPagoChargeForReceivable(opts: {
  clinicId: string;
  receivableId: string;
}) {
  const intent = await findUnresolvedMercadoPagoIntentForReceivable(opts);
  if (!intent) return;
  throw Object.assign(
    new Error(
      'Há uma cobrança Mercado Pago ainda pagável neste recebível. O recebimento manual fica bloqueado até essa cobrança ser resolvida.',
    ),
    { status: 409, code: 'RECEBE_MP_CHARGE_OPEN', intent_id: intent.id },
  );
}

export async function assertNoUnresolvedMercadoPagoChargeForComanda(opts: {
  clinicId: string;
  comandaId: string;
}) {
  const intent = await findUnresolvedMercadoPagoIntentForComanda(opts);
  if (!intent) return;
  throw Object.assign(
    new Error(
      'Há uma cobrança Mercado Pago ainda pagável nesta comanda. O Hub não invalida essa Order. Resolva a cobrança no provedor antes de receber localmente.',
    ),
    { status: 409, code: 'RECEBE_MP_CHARGE_OPEN', intent_id: intent.id },
  );
}
