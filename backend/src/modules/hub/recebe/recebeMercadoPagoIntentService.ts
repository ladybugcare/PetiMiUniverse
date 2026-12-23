import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../../../config/supabase.js';
import { getMercadoPagoCheckoutAdapter } from './providers/getTutorPaymentProvider.js';
import { loadRecebeMercadoPagoChargeCredentials } from './recebeMercadoPagoChargeCredentials.js';
import { formatMercadoPagoAmountFromCents } from './providers/mercadoPagoOrdersProvider.js';
import type { InfinitePayCheckoutItem } from './recebeIntentService.js';

const UNRESOLVED_MP_STATUSES = new Set(['open', 'creating', 'creation_unknown', 'expired']);
const STALE_CREATING_MS = 90_000;

function fail(message: string, status: number, code: string, extra?: Record<string, unknown>): never {
  throw Object.assign(new Error(message), { status, code, ...extra });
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

export function mercadoPagoIntentBlocksReplacement(intent: {
  provider?: unknown;
  status?: unknown;
}): boolean {
  return String(intent.provider) === 'mercadopago' && UNRESOLVED_MP_STATUSES.has(String(intent.status));
}

export async function findUnresolvedMercadoPagoIntent(opts: {
  clinicId: string;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
}) {
  const { data, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('source_type', opts.sourceType)
    .eq('source_id', opts.sourceId)
    .eq('provider', 'mercadopago')
    .in('status', ['open', 'creating', 'creation_unknown', 'expired'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

function itemsFromCheckout(items: InfinitePayCheckoutItem[], amountCents: number, description: string) {
  if (!items.length) {
    return [
      {
        title: description.slice(0, 120) || 'Cobrança',
        quantity: 1,
        unit_price: formatMercadoPagoAmountFromCents(amountCents),
      },
    ];
  }
  return items.map((item) => ({
    title: String(item.description || description).slice(0, 120),
    quantity: item.quantity,
    unit_price: formatMercadoPagoAmountFromCents(item.price),
  }));
}

export async function consultMercadoPagoIntent(intent: Record<string, unknown>) {
  const clinicId = String(intent.clinic_id);
  const payload = (intent.request_payload || {}) as Record<string, unknown>;
  const orderId = String(intent.provider_order_id || intent.checkout_slug || payload.provider_order_id || '');
  if (!orderId) {
    fail('A cobrança ainda não tem identificador externo para consulta', 409, 'RECEBE_MP_ORDER_ID_MISSING');
  }
  const creds = await loadRecebeMercadoPagoChargeCredentials({
    clinicId,
    unitId: (intent.unit_id as string | null) ?? null,
    purpose: 'consult',
    expectedConfigId: (intent.provider_config_id as string | null) ?? null,
    expectedMpUserId: payload.mp_user_id != null ? String(payload.mp_user_id) : null,
  });
  const adapter = getMercadoPagoCheckoutAdapter();
  return adapter.getOrder({
    accessToken: creds.accessToken,
    orderId,
    amountCents: Number(intent.amount_cents),
    externalReference: String(intent.provider_external_reference || intent.order_nsu),
    expectedUserId: creds.mpUserId,
  });
}

export async function recoverMercadoPagoCreationUnknown(intent: Record<string, unknown>) {
  const clinicId = String(intent.clinic_id);
  const payload = (intent.request_payload || {}) as Record<string, unknown>;
  const idempotencyKey = String(payload.idempotency_key || intent.id);
  const orderId = String(intent.provider_order_id || intent.checkout_slug || payload.provider_order_id || '');

  // Replay externo ainda não foi homologado. Sem id da Order, não reenviar o POST.
  if (!orderId) {
    fail(
      'Não foi possível confirmar se a cobrança foi criada. A cobrança anterior permanece em análise.',
      503,
      'CREATION_UNKNOWN',
      { intent_id: intent.id },
    );
  }

  try {
    const consulted = await consultMercadoPagoIntent(intent);
    const { data: updated, error } = await supabaseAdmin
      .from('hub_payment_intents')
      .update({
        status: 'open',
        checkout_url: consulted.checkoutUrl,
        checkout_slug: consulted.orderId,
        provider_order_id: consulted.orderId,
        provider_external_reference: consulted.externalReference || intent.order_nsu,
        updated_at: new Date().toISOString(),
      })
      .eq('id', intent.id)
      .eq('clinic_id', clinicId)
      .select('*')
      .single();
    if (error) throw error;
    await appendIntentEvent({
      clinicId,
      intentId: String(intent.id),
      eventType: 'creation_recovered',
      details: { via: 'consult', idempotency_key: idempotencyKey },
    });
    return { intent: updated, reused: true as const };
  } catch (error) {
    const err = error as Error & { code?: string };
    if (err.code && err.code !== 'RECEBE_MP_CONSULT_UNKNOWN' && err.code !== 'CREATION_UNKNOWN') {
      throw error;
    }
    fail(
      'Não foi possível confirmar se a cobrança foi criada. A cobrança anterior permanece em análise.',
      503,
      'CREATION_UNKNOWN',
      { intent_id: intent.id },
    );
  }
}

export async function createMercadoPagoCheckoutIntent(opts: {
  clinicId: string;
  unitId?: string | null;
  guardianId?: string | null;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
  amountCents: number;
  fingerprint: string;
  description: string;
  items: InfinitePayCheckoutItem[];
  allocations: Array<{ receivable_id: string; allocated_amount: number; sort_order: number }>;
  customer?: { name?: string; email?: string; phone_number?: string };
  actorUserId?: string | null;
  existingOpen?: Record<string, unknown> | null;
  forceNew?: boolean;
}) {
  if (opts.amountCents < 100) {
    fail('Valor mínimo da cobrança é R$ 1,00', 400, 'RECEBE_AMOUNT_MIN');
  }

  const unresolved = await findUnresolvedMercadoPagoIntent({
    clinicId: opts.clinicId,
    sourceType: opts.sourceType,
    sourceId: opts.sourceId,
  });
  const existing = opts.existingOpen || unresolved;

  if (existing && String(existing.provider) === 'mercadopago') {
    if (existing.status === 'creation_unknown') {
      return recoverMercadoPagoCreationUnknown(existing);
    }
    if (existing.status === 'creating') {
      const updatedAt = Date.parse(String(existing.updated_at || existing.created_at || ''));
      const stale = Number.isFinite(updatedAt) && Date.now() - updatedAt >= STALE_CREATING_MS;
      if (!stale) {
        fail('Já existe uma criação de link em andamento', 409, 'RECEBE_CREATION_IN_PROGRESS');
      }
      await supabaseAdmin
        .from('hub_payment_intents')
        .update({ status: 'creation_unknown', updated_at: new Date().toISOString() })
        .eq('id', existing.id)
        .eq('clinic_id', opts.clinicId)
        .eq('status', 'creating');
      return recoverMercadoPagoCreationUnknown({ ...existing, status: 'creation_unknown' });
    }
    if (
      existing.status === 'open' &&
      existing.fingerprint === opts.fingerprint &&
      existing.checkout_url &&
      !opts.forceNew
    ) {
      return { intent: existing, reused: true as const };
    }
    fail(
      'Há uma cobrança Mercado Pago ainda ativa nesta origem. Não é possível gerar outra nem trocar de provedor enquanto ela não for resolvida.',
      409,
      'RECEBE_PROVIDER_OPEN',
    );
  }

  if (opts.forceNew && existing) {
    fail(
      'Não é possível substituir a cobrança anterior sem um mecanismo comprovado de invalidação no provedor.',
      409,
      'RECEBE_PROVIDER_OPEN',
    );
  }

  const creds = await loadRecebeMercadoPagoChargeCredentials({
    clinicId: opts.clinicId,
    unitId: opts.unitId,
    purpose: 'create',
  });

  const intentId = randomUUID();
  const orderNsu = intentId;
  const validUntil = new Date(Date.now() + 24 * 3600 * 1000);
  const idempotencyKey = intentId;
  const payerEmail = String(opts.customer?.email || '').trim() || null;
  const mpItems = itemsFromCheckout(opts.items, opts.amountCents, opts.description);
  const requestPayload = {
    idempotency_key: idempotencyKey,
    description: opts.description,
    items: mpItems,
    payer_email: payerEmail,
    mp_user_id: creds.mpUserId,
    amount_cents: opts.amountCents,
    currency: 'BRL',
  };

  const { data: intent, error: insertError } = await supabaseAdmin
    .from('hub_payment_intents')
    .insert({
      id: intentId,
      clinic_id: opts.clinicId,
      unit_id: opts.unitId ?? null,
      guardian_id: opts.guardianId ?? null,
      provider: 'mercadopago',
      channel: 'checkout_link',
      source_type: opts.sourceType,
      source_id: opts.sourceId,
      status: 'creating',
      order_nsu: orderNsu,
      amount_cents: opts.amountCents,
      currency: 'BRL',
      fingerprint: opts.fingerprint,
      request_payload: requestPayload,
      items_snapshot: opts.allocations,
      valid_until: validUntil.toISOString(),
      single_payment: true,
      provider_config_id: creds.configId,
      provider_config_version_id: creds.configVersionId,
      provider_external_reference: orderNsu,
      created_by_user_id: opts.actorUserId ?? null,
    })
    .select('*')
    .single();
  if (insertError) {
    const code = String((insertError as { code?: string }).code || '');
    if (code === '23505') {
      fail('Já existe uma criação de link em andamento', 409, 'RECEBE_CREATION_IN_PROGRESS');
    }
    throw insertError;
  }

  await supabaseAdmin.from('hub_payment_intent_allocations').insert(
    opts.allocations.map((allocation) => ({
      intent_id: intentId,
      clinic_id: opts.clinicId,
      receivable_id: allocation.receivable_id,
      allocated_amount: allocation.allocated_amount,
      sort_order: allocation.sort_order,
    })),
  );

  const latestCreds = await loadRecebeMercadoPagoChargeCredentials({
    clinicId: opts.clinicId,
    unitId: opts.unitId,
    purpose: 'create',
    expectedConfigId: creds.configId,
    expectedMpUserId: creds.mpUserId,
  });

  const adapter = getMercadoPagoCheckoutAdapter();
  let createdOrderId: string | null = null;
  try {
    const created = await adapter.createOrder({
      accessToken: latestCreds.accessToken,
      idempotencyKey,
      amountCents: opts.amountCents,
      currency: 'BRL',
      externalReference: orderNsu,
      description: opts.description,
      items: mpItems,
      payerEmail,
      expectedUserId: latestCreds.mpUserId,
    });
    createdOrderId = created.orderId;

    const { data: updated, error } = await supabaseAdmin
      .from('hub_payment_intents')
      .update({
        status: 'open',
        checkout_url: created.checkoutUrl,
        checkout_slug: created.orderId,
        provider_order_id: created.orderId,
        provider_external_reference: created.externalReference || orderNsu,
        request_payload: {
          ...requestPayload,
          provider_order_id: created.orderId,
          provider_status: created.status,
        },
        updated_at: new Date().toISOString(),
      })
      .eq('id', intentId)
      .eq('clinic_id', opts.clinicId)
      .select('*')
      .single();
    if (error) throw error;

    await appendIntentEvent({
      clinicId: opts.clinicId,
      intentId,
      eventType: 'link_created',
      details: { has_url: true, provider: 'mercadopago' },
    });
    return { intent: updated, reused: false as const };
  } catch (error) {
    const err = error as Error & { status?: number; code?: string };
    const ambiguous =
      Boolean(createdOrderId) ||
      err.code === 'CREATION_UNKNOWN' ||
      !err.status ||
      err.status >= 500 ||
      err.status === 408;
    if (ambiguous) {
      await supabaseAdmin
        .from('hub_payment_intents')
        .update({
          status: 'creation_unknown',
          ...(createdOrderId
            ? {
                provider_order_id: createdOrderId,
                checkout_slug: createdOrderId,
                provider_external_reference: orderNsu,
              }
            : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', intentId)
        .eq('clinic_id', opts.clinicId);
      await appendIntentEvent({
        clinicId: opts.clinicId,
        intentId,
        eventType: 'creation_unknown',
        details: { reason: createdOrderId ? 'persist_after_provider' : 'timeout_or_ambiguous' },
      });
      fail(
        'Não foi possível confirmar se a cobrança foi criada. Tente de novo em instantes.',
        503,
        'CREATION_UNKNOWN',
        { intent_id: intentId },
      );
    }
    await supabaseAdmin
      .from('hub_payment_intents')
      .update({ status: 'cancelled_locally', updated_at: new Date().toISOString() })
      .eq('id', intentId);
    throw error;
  }
}
