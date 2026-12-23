import { createHash, randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../../../config/supabase.js';
import { assertRecebeCreateAccess } from './recebeEntitlements.js';
import {
  getClinicInfinitePayConfig,
  loadApiKeyForVersion,
} from './recebeConfigService.js';
import { getInfinitePayCheckoutAdapter } from './providers/getTutorPaymentProvider.js';
import { isTutorPaymentProviderId, type TutorPaymentProviderId } from './providers/types.js';
import { assertRecebeMercadoPagoChargeEnabled } from './recebeMercadoPagoFeatureFlag.js';
import {
  evaluateRecebeCheckoutEligibility,
  pickAutomaticCheckoutProvider,
} from './recebeCheckoutEligibility.js';
import {
  createMercadoPagoCheckoutIntent,
  findUnresolvedMercadoPagoIntent,
  mercadoPagoIntentBlocksReplacement,
  recoverMercadoPagoCreationUnknown,
} from './recebeMercadoPagoIntentService.js';
import { fetchPostedAndLineRefundByReceivableIds } from '../hubFinanceLedger.js';
import {
  assertNoUnresolvedPaymentForSource,
  assertReceivablesBelongToSource,
} from './recebeSourceOwnership.js';

function backendPublicUrl(): string {
  return String(process.env.BACKEND_PUBLIC_URL || process.env.API_PUBLIC_URL || '').replace(/\/$/, '');
}

function fingerprintOf(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export type InfinitePayCheckoutItem = {
  quantity: number;
  /** Preço unitário em centavos (contrato InfinitePay). */
  price: number;
  description: string;
};

type ReceivableLineRow = {
  description: string | null;
  quantity: number | null;
  unit_sale_amount: number | null;
  line_total: number | null;
};

/**
 * Monta `items` do checkout a partir das linhas do recebível.
 * A soma quantity×price casa com `amountCents` (ajuste na última linha).
 */
export function buildInfinitePayItemsFromReceivableLines(
  lines: ReceivableLineRow[],
  amountCents: number,
  fallbackDescription: string,
): InfinitePayCheckoutItem[] {
  const fallback = (fallbackDescription || 'Cobrança').trim().slice(0, 120) || 'Cobrança';
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return [{ quantity: 1, price: Math.max(0, Math.round(amountCents || 0)), description: fallback }];
  }

  const usable = lines
    .map((l) => {
      const qtyRaw = Number(l.quantity);
      const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.round(qtyRaw) : 1;
      const lineTotal = Number(l.line_total ?? 0);
      const unit = Number(l.unit_sale_amount ?? 0);
      const fromTotal = Math.round(lineTotal * 100);
      const fromUnit = Math.round(unit * qty * 100);
      const lineTotalCents = fromTotal > 0 ? fromTotal : fromUnit;
      const descRaw = String(l.description || '').trim();
      const description = (descRaw || 'Item').slice(0, 120);
      return { qty, lineTotalCents, description };
    })
    .filter((l) => l.lineTotalCents > 0);

  if (!usable.length) {
    return [{ quantity: 1, price: amountCents, description: fallback }];
  }

  // Uma linha de checkout por item da comanda (qty no texto se > 1) para o tutor ler o descritivo.
  const weightSum = usable.reduce((s, l) => s + l.lineTotalCents, 0) || 1;
  let allocated = 0;
  const items: InfinitePayCheckoutItem[] = usable.map((l, index) => {
    const isLast = index === usable.length - 1;
    const share = isLast
      ? amountCents - allocated
      : Math.max(0, Math.round((amountCents * l.lineTotalCents) / weightSum));
    if (!isLast) allocated += share;
    const description =
      l.qty > 1 ? `${l.description} (×${l.qty})`.slice(0, 120) : l.description;
    return { quantity: 1, price: share, description };
  });

  const positive = items.filter((it) => it.price > 0);
  if (!positive.length) {
    return [{ quantity: 1, price: amountCents, description: fallback }];
  }

  const sum = positive.reduce((s, it) => s + it.quantity * it.price, 0);
  if (sum !== amountCents) {
    const last = positive[positive.length - 1]!;
    last.price = Math.max(1, last.price + (amountCents - sum));
  }
  return positive;
}

function hasPositiveCheckoutLines(lines: ReceivableLineRow[]): boolean {
  return lines.some((l) => {
    const total = Number(l.line_total ?? 0);
    const unit = Number(l.unit_sale_amount ?? 0);
    const qty = Number(l.quantity ?? 1);
    return total > 0 || unit * (Number.isFinite(qty) && qty > 0 ? qty : 1) > 0;
  });
}

async function loadReceivableLinesForCheckout(
  clinicId: string,
  receivableIds: string[],
): Promise<ReceivableLineRow[]> {
  if (!receivableIds.length) return [];
  const { data, error } = await supabaseAdmin
    .from('hub_receivable_lines')
    .select('description, quantity, unit_sale_amount, line_total, receivable_id, sort_order')
    .eq('clinic_id', clinicId)
    .in('receivable_id', receivableIds)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return (data || []) as ReceivableLineRow[];
}

async function loadComandaItemsForCheckout(comandaId: string): Promise<ReceivableLineRow[]> {
  const { data, error } = await supabaseAdmin
    .from('hub_comanda_items')
    .select('description, quantity, unit_amount, line_total, sort_order')
    .eq('comanda_id', comandaId)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return (data || []).map((row) => ({
    description: (row.description as string | null) ?? null,
    quantity: row.quantity != null ? Number(row.quantity) : 1,
    unit_sale_amount: row.unit_amount != null ? Number(row.unit_amount) : null,
    line_total: row.line_total != null ? Number(row.line_total) : null,
  }));
}

async function loadCheckoutLines(opts: {
  clinicId: string;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
  receivableIds: string[];
}): Promise<ReceivableLineRow[]> {
  let lines = await loadReceivableLinesForCheckout(opts.clinicId, opts.receivableIds);
  if (!hasPositiveCheckoutLines(lines)) {
    // Mitiga race leave_pending → createIntent (linhas ainda não visíveis).
    await new Promise((r) => setTimeout(r, 250));
    lines = await loadReceivableLinesForCheckout(opts.clinicId, opts.receivableIds);
  }
  if (!hasPositiveCheckoutLines(lines) && opts.sourceType === 'comanda') {
    const fromComanda = await loadComandaItemsForCheckout(opts.sourceId);
    if (hasPositiveCheckoutLines(fromComanda)) return fromComanda;
  }
  return lines;
}

export async function supersedeOpenIntentsForSource(opts: {
  clinicId: string;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
}) {
  await supabaseAdmin
    .from('hub_payment_intents')
    .update({ status: 'superseded', updated_at: new Date().toISOString() })
    .eq('clinic_id', opts.clinicId)
    .eq('source_type', opts.sourceType)
    .eq('source_id', opts.sourceId)
    .in('status', ['open', 'creating', 'creation_unknown'])
    .neq('provider', 'mercadopago');
}

async function appendIntentEvent(opts: {
  clinicId: string;
  intentId: string;
  eventType: string;
  details?: Record<string, unknown>;
}) {
  await supabaseAdmin.from('hub_payment_intent_events').insert({
    clinic_id: opts.clinicId,
    intent_id: opts.intentId,
    event_type: opts.eventType,
    details_sanitized: opts.details ?? {},
  });
}

export type RecebeIntentPaymentState =
  | 'pending'
  | 'paid'
  | 'received_unallocated'
  | 'needs_review'
  | 'refund_reported';

export type RecebeIntentPaymentTransaction = {
  intent_id: string | null;
  provider_status: string | null;
  accounting_status: string | null;
};

/**
 * Situação do pagamento gravada no Hub.
 * O pagamento por link não altera o status do intent para completed, então a
 * transação do provedor é a evidência de pagamento recebido.
 * Esta classificação não consulta a InfinitePay.
 */
export function resolveRecebeIntentPaymentState(
  intent: { id: string; status: string },
  transactions: RecebeIntentPaymentTransaction[],
): RecebeIntentPaymentState {
  const linked = transactions.filter((txn) => txn.intent_id === intent.id);
  if (linked.some((txn) => txn.provider_status === 'refund_reported')) return 'refund_reported';
  if (linked.some((txn) => txn.accounting_status === 'needs_review')) return 'needs_review';
  if (
    linked.some(
      (txn) =>
        txn.provider_status === 'paid' &&
        (txn.accounting_status === 'allocated' || txn.accounting_status === 'allocated_via_credit'),
    )
  ) {
    return 'paid';
  }
  if (linked.some((txn) => txn.provider_status === 'paid')) return 'received_unallocated';
  if (intent.status === 'completed') return 'paid';
  return 'pending';
}

export async function listIntentsForSource(opts: {
  clinicId: string;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
}) {
  const { data, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, status, channel, checkout_url, amount_cents, valid_until, provider, created_at, order_nsu')
    .eq('clinic_id', opts.clinicId)
    .eq('source_type', opts.sourceType)
    .eq('source_id', opts.sourceId)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw error;
  const intents = data || [];
  if (intents.length === 0) return intents;

  const { data: transactions, error: transactionError } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('intent_id, provider_status, accounting_status')
    .eq('clinic_id', opts.clinicId)
    .in(
      'intent_id',
      intents.map((intent) => intent.id),
    );
  if (transactionError) throw transactionError;

  return intents.map((intent) => ({
    ...intent,
    payment_state: resolveRecebeIntentPaymentState(intent, transactions || []),
  }));
}

const CANCELABLE_INTENT_STATUSES = new Set(['open', 'creating', 'creation_unknown']);

/**
 * Cancela o link no Hub (status cancelled_locally).
 * Não revoga o checkout na InfinitePay — o Hub deixa de alocar pagamentos deste intent.
 */
export async function cancelLocalRecebeIntent(opts: {
  clinicId: string;
  intentId: string;
  actorUserId?: string | null;
}) {
  await assertRecebeCreateAccess(opts.clinicId);

  const { data: intent, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('*')
    .eq('id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (error) throw error;
  if (!intent) {
    throw Object.assign(new Error('Cobrança online não encontrada'), { status: 404 });
  }

  const status = String(intent.status);
  if (status === 'cancelled_locally' || status === 'superseded' || status === 'expired') {
    return { intent, already: true as const };
  }
  if (status === 'paid' || status === 'settled' || status === 'allocated') {
    throw Object.assign(new Error('Não é possível cancelar: o pagamento já foi confirmado'), {
      status: 409,
    });
  }
  if (!CANCELABLE_INTENT_STATUSES.has(status)) {
    throw Object.assign(new Error(`Status ${status} não permite cancelamento`), { status: 409 });
  }

  if (mercadoPagoIntentBlocksReplacement(intent) || String(intent.provider) === 'mercadopago') {
    throw Object.assign(
      new Error(
        'A cobrança Mercado Pago continua pagável no provedor. O Hub não cancela nem substitui este link sem um mecanismo comprovado de invalidação.',
      ),
      { status: 409, code: 'RECEBE_MP_CANCEL_UNPROVEN' },
    );
  }

  if (String(intent.channel) === 'infinite_tap') {
    const { data: txn } = await supabaseAdmin
      .from('hub_payment_provider_transactions')
      .select('id')
      .eq('intent_id', opts.intentId)
      .eq('clinic_id', opts.clinicId)
      .limit(1)
      .maybeSingle();
    if (txn) {
      throw Object.assign(new Error('Não é possível cancelar: o pagamento já foi confirmado'), {
        status: 409,
      });
    }
    const { cancelTapHandoffsForIntent } = await import('./recebeTapHandoffService.js');
    await cancelTapHandoffsForIntent(opts.clinicId, opts.intentId);
  }

  const { data: updated, error: uErr } = await supabaseAdmin
    .from('hub_payment_intents')
    .update({ status: 'cancelled_locally', updated_at: new Date().toISOString() })
    .eq('id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .select('*')
    .single();
  if (uErr) throw uErr;

  await appendIntentEvent({
    clinicId: opts.clinicId,
    intentId: opts.intentId,
    eventType: 'cancelled_locally',
    details: { by_user_id: opts.actorUserId ?? null },
  });

  return { intent: updated, already: false as const };
}

/**
 * Cria ou reutiliza Payment Intent + link InfinitePay para uma comanda (P0)
 * ou charge_bundle (P1).
 */
export async function createOrReusePaymentIntent(opts: {
  clinicId: string;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
  unitId?: string | null;
  guardianId?: string | null;
  receivableIds: string[];
  description: string;
  customer?: { name?: string; email?: string; phone_number?: string };
  actorUserId?: string | null;
  /** Força novo link mesmo com fingerprint igual (evitar por padrão). */
  forceNew?: boolean;
  provider?: TutorPaymentProviderId;
}) {
  await assertRecebeCreateAccess(opts.clinicId);
  await expireOpenIntentsLazy(opts.clinicId).catch(() => undefined);
  const unresolvedMpEarly = await findUnresolvedMercadoPagoIntent({
    clinicId: opts.clinicId,
    sourceType: opts.sourceType,
    sourceId: opts.sourceId,
  });
  if (unresolvedMpEarly && opts.provider && opts.provider !== 'mercadopago') {
    throw Object.assign(
      new Error(
        'Há uma cobrança Mercado Pago ainda ativa nesta origem. Não é possível gerar outra nem trocar de provedor enquanto ela não for resolvida.',
      ),
      { status: 409, code: 'RECEBE_PROVIDER_OPEN' },
    );
  }
  if (opts.provider === 'mercadopago') {
    assertRecebeMercadoPagoChargeEnabled();
  }
  const eligibility = await evaluateRecebeCheckoutEligibility({
    clinicId: opts.clinicId,
    unitId: opts.unitId,
    grantAlreadyAsserted: true,
  });
  const requestedProvider = pickAutomaticCheckoutProvider(
    eligibility,
    opts.provider ?? (eligibility.eligible_providers.includes('infinitepay') ? 'infinitepay' : null),
  );
  if (!isTutorPaymentProviderId(requestedProvider)) {
    throw Object.assign(new Error('Provedor de cobrança inválido'), { status: 400 });
  }
  if (requestedProvider === 'mercadopago') {
    assertRecebeMercadoPagoChargeEnabled();
  }

  if (!opts.receivableIds.length) {
    throw Object.assign(new Error('Nenhum recebível para cobrar'), { status: 400 });
  }

  const { data: receivables, error: recErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('id, clinic_id, final_amount, status, guardian_id, unit_id, comanda_id, created_at')
    .eq('clinic_id', opts.clinicId)
    .in('id', opts.receivableIds);
  if (recErr) throw recErr;
  if (!receivables?.length) {
    throw Object.assign(new Error('Recebíveis não encontrados'), { status: 404 });
  }
  await assertReceivablesBelongToSource({
    clinicId: opts.clinicId,
    sourceType: opts.sourceType,
    sourceId: opts.sourceId,
    receivableIds: opts.receivableIds,
    receivables,
  });
  await assertNoUnresolvedPaymentForSource({
    clinicId: opts.clinicId,
    sourceType: opts.sourceType,
    sourceId: opts.sourceId,
  });

  const openRecs = receivables.filter((r) => !['cancelled', 'refunded', 'paid'].includes(String(r.status)));
  if (!openRecs.length) {
    throw Object.assign(new Error('Não há saldo em aberto para gerar link'), { status: 409 });
  }

  // FIFO estável: mais antigo primeiro (created_at ASC), id ASC como desempate.
  const sortedOpenRecs = [...openRecs].sort((a, b) => {
    const ca = String(a.created_at ?? '');
    const cb = String(b.created_at ?? '');
    if (ca !== cb) return ca < cb ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });

  // Saldos efetivos — usa pago líquido (posted − refunds de linha) alinhado ao ledger.
  const { postedByRec, lineRefundByRec } = await fetchPostedAndLineRefundByReceivableIds(
    sortedOpenRecs.map((r) => String(r.id)),
  );

  const allocations: Array<{ receivable_id: string; allocated_amount: number; sort_order: number }> = [];
  let total = 0;
  let sort = 0;
  for (const rec of sortedOpenRecs) {
    const id = String(rec.id);
    const posted = postedByRec.get(id) ?? 0;
    const lineRefunds = lineRefundByRec.get(id) ?? 0;
    const netPaid = Math.max(0, Math.round((posted - lineRefunds) * 100) / 100);
    const due = Math.round((Number(rec.final_amount) - netPaid) * 100) / 100;
    if (due <= 0.009) continue;
    allocations.push({ receivable_id: id, allocated_amount: due, sort_order: sort++ });
    total = Math.round((total + due) * 100) / 100;
  }
  if (total <= 0.009 || !allocations.length) {
    throw Object.assign(new Error('Saldo em aberto insuficiente'), { status: 409 });
  }

  const amountCents = Math.round(total * 100);
  if (amountCents < 100) {
    throw Object.assign(new Error('Valor mínimo InfinitePay é R$ 1,00'), { status: 400 });
  }

  const receivableLines = await loadCheckoutLines({
    clinicId: opts.clinicId,
    sourceType: opts.sourceType,
    sourceId: opts.sourceId,
    receivableIds: allocations.map((a) => a.receivable_id),
  });
  const checkoutItems = buildInfinitePayItemsFromReceivableLines(
    receivableLines,
    amountCents,
    opts.description,
  );

  const fingerprint = fingerprintOf({
    clinicId: opts.clinicId,
    sourceType: opts.sourceType,
    sourceId: opts.sourceId,
    allocations,
    amountCents,
    items: checkoutItems,
  });

  const { data: existingOpen } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('source_type', opts.sourceType)
    .eq('source_id', opts.sourceId)
    .in('status', ['open', 'creating', 'creation_unknown'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const unresolvedMp = await findUnresolvedMercadoPagoIntent({
    clinicId: opts.clinicId,
    sourceType: opts.sourceType,
    sourceId: opts.sourceId,
  });
  if (unresolvedMp && requestedProvider !== 'mercadopago') {
    throw Object.assign(
      new Error(
        'Há uma cobrança Mercado Pago ainda ativa nesta origem. Não é possível gerar outra nem trocar de provedor enquanto ela não for resolvida.',
      ),
      { status: 409, code: 'RECEBE_PROVIDER_OPEN' },
    );
  }

  if (existingOpen && String(existingOpen.provider || 'infinitepay') !== requestedProvider) {
    throw Object.assign(new Error('Já existe uma cobrança aberta de outro provedor nesta origem'), {
      status: 409,
      code: 'RECEBE_PROVIDER_OPEN',
    });
  }

  if (existingOpen && String(existingOpen.channel) === 'infinite_tap') {
    throw Object.assign(
      new Error('Há uma cobrança por aproximação em andamento. Cancele-a antes de gerar o link.'),
      { status: 409, code: 'RECEBE_TAP_OPEN' },
    );
  }

  if (requestedProvider === 'mercadopago') {
    return createMercadoPagoCheckoutIntent({
      clinicId: opts.clinicId,
      unitId: opts.unitId ?? openRecs[0]?.unit_id ?? null,
      guardianId: opts.guardianId ?? openRecs[0]?.guardian_id ?? null,
      sourceType: opts.sourceType,
      sourceId: opts.sourceId,
      amountCents,
      fingerprint,
      description: opts.description,
      items: checkoutItems,
      allocations,
      customer: opts.customer,
      actorUserId: opts.actorUserId,
      existingOpen: (existingOpen as Record<string, unknown> | null) || unresolvedMp,
      forceNew: opts.forceNew === true,
    });
  }

  if (existingOpen && mercadoPagoIntentBlocksReplacement(existingOpen)) {
    throw Object.assign(
      new Error(
        'Há uma cobrança Mercado Pago ainda ativa nesta origem. Não é possível gerar outra nem trocar de provedor enquanto ela não for resolvida.',
      ),
      { status: 409, code: 'RECEBE_PROVIDER_OPEN' },
    );
  }

  if (existingOpen && !opts.forceNew) {
    if (
      existingOpen.status === 'open' &&
      existingOpen.fingerprint === fingerprint &&
      existingOpen.checkout_url &&
      new Date(existingOpen.valid_until).getTime() > Date.now()
    ) {
      return { intent: existingOpen, reused: true as const };
    }
    if (existingOpen.status === 'creation_unknown') {
      return recoverCreationUnknown(existingOpen);
    }
    if (existingOpen.status === 'creating') {
      throw Object.assign(new Error('Já existe uma criação de link em andamento'), { status: 409 });
    }
    // fingerprint mudou, expirou ou itens genéricos → supersede
    await supabaseAdmin
      .from('hub_payment_intents')
      .update({ status: 'superseded', updated_at: new Date().toISOString() })
      .eq('id', existingOpen.id)
      .eq('clinic_id', opts.clinicId);
  } else if (existingOpen && opts.forceNew) {
    if (String(existingOpen.provider) === 'mercadopago') {
      throw Object.assign(
        new Error(
          'Não é possível substituir a cobrança anterior sem um mecanismo comprovado de invalidação no provedor.',
        ),
        { status: 409, code: 'RECEBE_PROVIDER_OPEN' },
      );
    }
    await supersedeOpenIntentsForSource({
      clinicId: opts.clinicId,
      sourceType: opts.sourceType,
      sourceId: opts.sourceId,
    });
  }

  const config = await getClinicInfinitePayConfig(opts.clinicId, opts.unitId);
  if (!config || config.status !== 'ready' || !config.current_version_id) {
    throw Object.assign(
      new Error(
        'Configure a InfinitePay em Configurações → Petmi Recebe antes de gerar links',
      ),
      { status: 409, code: 'RECEBE_CONFIG_REQUIRED' },
    );
  }

  const creds = await loadApiKeyForVersion({
    clinicId: opts.clinicId,
    configVersionId: config.current_version_id,
  });
  const validHours = Number(creds.publicConfig.default_valid_hours || 72);
  const validUntil = new Date(Date.now() + Math.max(1, validHours) * 3600 * 1000);

  const intentId = randomUUID();
  const orderNsu = intentId;
  const placeholderPayload = {
    handle: creds.handle,
    order_nsu: orderNsu,
    items: checkoutItems,
    options: { single_payment: true, valid_until: validUntil.toISOString() },
  };

  const { data: intent, error: iErr } = await supabaseAdmin
    .from('hub_payment_intents')
    .insert({
      id: intentId,
      clinic_id: opts.clinicId,
      unit_id: opts.unitId ?? openRecs[0]?.unit_id ?? null,
      guardian_id: opts.guardianId ?? openRecs[0]?.guardian_id ?? null,
      provider: 'infinitepay',
      channel: 'checkout_link',
      source_type: opts.sourceType,
      source_id: opts.sourceId,
      status: 'creating',
      order_nsu: orderNsu,
      amount_cents: amountCents,
      currency: 'BRL',
      fingerprint,
      request_payload: placeholderPayload,
      items_snapshot: allocations,
      valid_until: validUntil.toISOString(),
      single_payment: true,
      provider_config_id: config.id,
      provider_config_version_id: config.current_version_id,
      created_by_user_id: opts.actorUserId ?? null,
    })
    .select('*')
    .single();
  if (iErr) throw iErr;

  await supabaseAdmin.from('hub_payment_intent_allocations').insert(
    allocations.map((a) => ({
      intent_id: intentId,
      clinic_id: opts.clinicId,
      receivable_id: a.receivable_id,
      allocated_amount: a.allocated_amount,
      sort_order: a.sort_order,
    })),
  );

  return finalizeCreateWithProvider({
    intent,
    apiKey: creds.apiKey,
    handle: creds.handle,
    customer: opts.customer,
    items: checkoutItems,
  });
}

async function finalizeCreateWithProvider(opts: {
  intent: Record<string, unknown>;
  apiKey: string;
  handle: string;
  customer?: { name?: string; email?: string; phone_number?: string };
  items: InfinitePayCheckoutItem[];
}) {
  const intentId = String(opts.intent.id);
  const clinicId = String(opts.intent.clinic_id);
  const amountCents = Number(opts.intent.amount_cents);
  const provider = getInfinitePayCheckoutAdapter();
  const webhookUrl = `${backendPublicUrl()}/api/public/recebe/infinitepay/webhook`;
  if (!backendPublicUrl()) {
    await markCreationUnknown(intentId, clinicId, 'BACKEND_PUBLIC_URL não configurada');
    throw Object.assign(new Error('BACKEND_PUBLIC_URL é obrigatória para webhooks InfinitePay'), {
      status: 503,
    });
  }

  const items =
    opts.items?.length > 0
      ? opts.items
      : [{ quantity: 1, price: amountCents, description: 'Cobrança' }];

  // Sem redirect_url: a InfinitePay mostra o comprovante ao cliente.
  // Confirmação no Hub fica no webhook (rota /retorno permanece só para links antigos).
  const canonicalPayload: Record<string, unknown> = {
    handle: opts.handle.replace(/^\$/, ''),
    order_nsu: String(opts.intent.order_nsu),
    webhook_url: webhookUrl,
    customer: opts.customer,
    items,
    options: {
      single_payment: true,
      valid_until: String(opts.intent.valid_until),
    },
  };

  // Persiste payload exact ANTES do POST (recovery creation_unknown)
  await supabaseAdmin
    .from('hub_payment_intents')
    .update({
      request_payload: canonicalPayload,
      updated_at: new Date().toISOString(),
    })
    .eq('id', intentId)
    .eq('clinic_id', clinicId);

  try {
    const result = await provider.createCheckoutLinkFromExactPayload({
      apiKey: opts.apiKey,
      requestPayload: canonicalPayload,
    });

    const { data: updated, error } = await supabaseAdmin
      .from('hub_payment_intents')
      .update({
        status: 'open',
        checkout_url: result.checkoutUrl,
        checkout_slug: result.slug ?? null,
        request_payload: result.requestPayload,
        updated_at: new Date().toISOString(),
      })
      .eq('id', intentId)
      .eq('clinic_id', clinicId)
      .select('*')
      .single();
    if (error) throw error;

    await appendIntentEvent({
      clinicId,
      intentId,
      eventType: 'link_created',
      details: { has_url: true },
    });
    return { intent: updated, reused: false as const };
  } catch (e: unknown) {
    const err = e as Error & { status?: number };
    const ambiguous = !err.status || err.status >= 500 || err.status === 408;
    if (ambiguous) {
      await markCreationUnknown(intentId, clinicId, err.message || 'timeout');
      throw Object.assign(
        new Error('Criação do link em estado incerto. Use recuperar/reutilizar o mesmo pedido.'),
        { status: 503, code: 'CREATION_UNKNOWN', intent_id: intentId },
      );
    }
    await supabaseAdmin
      .from('hub_payment_intents')
      .update({ status: 'cancelled_locally', updated_at: new Date().toISOString() })
      .eq('id', intentId);
    throw e;
  }
}

async function markCreationUnknown(intentId: string, clinicId: string, reason: string) {
  await supabaseAdmin
    .from('hub_payment_intents')
    .update({ status: 'creation_unknown', updated_at: new Date().toISOString() })
    .eq('id', intentId)
    .eq('clinic_id', clinicId);
  await appendIntentEvent({
    clinicId,
    intentId,
    eventType: 'creation_unknown',
    details: { reason: reason.slice(0, 200) },
  });
}

async function recoverCreationUnknown(intent: Record<string, unknown>) {
  const clinicId = String(intent.clinic_id);
  const versionId = String(intent.provider_config_version_id || '');
  if (!versionId) throw Object.assign(new Error('Intent sem config version'), { status: 409 });
  if (String(intent.provider || 'infinitepay') === 'mercadopago') {
    return recoverMercadoPagoCreationUnknown(intent);
  }
  if (String(intent.provider || 'infinitepay') !== 'infinitepay') {
    throw Object.assign(new Error('Provedor de cobrança inválido'), { status: 400 });
  }
  const creds = await loadApiKeyForVersion({ clinicId, configVersionId: versionId });
  // Reenvia o MESMO request_payload persistido — sem novo fingerprint / payload
  const provider = getInfinitePayCheckoutAdapter();
  const payload = (intent.request_payload || {}) as Record<string, unknown>;
  if (!payload.order_nsu || !payload.handle) {
    throw Object.assign(new Error('request_payload incompleto para recovery'), { status: 409 });
  }
  // Garante handle/credentials alinhados à versão histórica
  const exactPayload = {
    ...payload,
    handle: String(payload.handle || creds.handle).replace(/^\$/, ''),
  };
  try {
    const result = await provider.createCheckoutLinkFromExactPayload({
      apiKey: creds.apiKey,
      requestPayload: exactPayload,
    });
    const { data: updated, error } = await supabaseAdmin
      .from('hub_payment_intents')
      .update({
        status: 'open',
        checkout_url: result.checkoutUrl,
        checkout_slug: result.slug ?? null,
        request_payload: result.requestPayload,
        updated_at: new Date().toISOString(),
      })
      .eq('id', intent.id)
      .select('*')
      .single();
    if (error) throw error;
    await appendIntentEvent({
      clinicId,
      intentId: String(intent.id),
      eventType: 'creation_recovered',
    });
    return { intent: updated, reused: true as const };
  } catch (e) {
    throw Object.assign(e as Error, { status: 503, code: 'CREATION_UNKNOWN' });
  }
}

/** Expira intents open cujo valid_until já passou (lazy, sob demanda). */
export async function expireOpenIntentsLazy(clinicId: string, intentId?: string) {
  let q = supabaseAdmin
    .from('hub_payment_intents')
    .update({ status: 'expired', updated_at: new Date().toISOString() })
    .eq('clinic_id', clinicId)
    .eq('status', 'open')
    .neq('provider', 'mercadopago')
    .lt('valid_until', new Date().toISOString());
  if (intentId) q = q.eq('id', intentId);
  await q;
}
