import { createHash } from 'node:crypto';
import { supabaseAdmin } from '../../../config/supabase.js';
import { loadApiKeyForVersion } from './recebeConfigService.js';
import { getInfinitePayCheckoutAdapter } from './providers/getTutorPaymentProvider.js';
import { isTutorPaymentProviderId, type TutorPaymentProviderId } from './providers/types.js';
import { allocateProviderTransaction } from './recebeAllocateService.js';
import { openPaymentException } from './recebeExceptions.js';
import { assertRecebeMercadoPagoPaymentConfirmationUnavailable } from './recebeMercadoPagoFeatureFlag.js';

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function buildInboxDedupeKey(opts: {
  provider: string;
  source: string;
  orderNsu?: string | null;
  transactionNsu?: string | null;
  eventType?: string | null;
  slug?: string | null;
}): string {
  const basis = [
    opts.provider,
    opts.source,
    opts.eventType || '',
    opts.orderNsu || '',
    opts.transactionNsu || '',
    opts.slug || '',
  ].join('|');
  return createHash('sha256').update(basis).digest('hex');
}

/** Persiste na inbox ANTES do ACK. Dedup por UNIQUE(provider, dedupe_key). */
export async function enqueueRecebeInbox(opts: {
  provider?: TutorPaymentProviderId;
  source:
    | 'webhook'
    | 'redirect'
    | 'manual_verify'
    | 'admin_reprocess'
    | 'tap_return'
    | 'tap_manual_confirm';
  payload: Record<string, unknown>;
  eventType?: string | null;
  clinicId?: string | null;
}) {
  const provider = opts.provider || 'infinitepay';
  const orderNsu = String(opts.payload.order_nsu || opts.payload.orderNsu || '').trim() || null;
  const transactionNsu =
    String(opts.payload.transaction_nsu || opts.payload.transactionNsu || '').trim() || null;
  const slug =
    String(opts.payload.invoice_slug || opts.payload.slug || '').trim() || null;
  const eventType = opts.eventType || String(opts.payload.event || opts.payload.type || '') || null;

  const dedupe_key = buildInboxDedupeKey({
    provider,
    source: opts.source,
    orderNsu,
    transactionNsu,
    eventType,
    slug,
  });

  const { data, error } = await supabaseAdmin
    .from('hub_payment_webhook_inbox')
    .upsert(
      {
        clinic_id: opts.clinicId ?? null,
        provider,
        dedupe_key,
        source: opts.source,
        event_type: eventType,
        payload: opts.payload,
        status: 'received',
        next_attempt_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'provider,dedupe_key', ignoreDuplicates: true },
    )
    .select('*')
    .maybeSingle();

  if (error && !String(error.message || '').includes('duplicate')) {
    // upsert ignoreDuplicates may return null data — fetch existing
    const { data: existing } = await supabaseAdmin
      .from('hub_payment_webhook_inbox')
      .select('*')
      .eq('provider', provider)
      .eq('dedupe_key', dedupe_key)
      .maybeSingle();
    if (existing) return existing;
    throw error;
  }

  if (!data) {
    const { data: existing } = await supabaseAdmin
      .from('hub_payment_webhook_inbox')
      .select('*')
      .eq('provider', provider)
      .eq('dedupe_key', dedupe_key)
      .maybeSingle();
    return existing;
  }
  return data;
}

export async function processInboxItem(inboxId: string, leaseOwner = 'worker') {
  const leaseUntil = new Date(Date.now() + 60_000).toISOString();
  const { data: row } = await supabaseAdmin
    .from('hub_payment_webhook_inbox')
    .select('*')
    .eq('id', inboxId)
    .maybeSingle();
  if (!row) return { ok: false, reason: 'not_found' };
  if (!['received', 'failed'].includes(String(row.status))) {
    return { ok: false, reason: 'not_claimable' };
  }

  const nextAttempts = Number(row.attempts || 0) + 1;
  await supabaseAdmin
    .from('hub_payment_webhook_inbox')
    .update({
      status: 'processing',
      leased_until: leaseUntil,
      lease_owner: leaseOwner,
      attempts: nextAttempts,
      updated_at: new Date().toISOString(),
    })
    .eq('id', inboxId)
    .in('status', ['received', 'failed']);

  const payload = asRecord(row.payload);
  const eventType = String(row.event_type || payload.event || '').toLowerCase();

  try {
    if (String(row.source) === 'tap_return' || String(row.source) === 'tap_manual_confirm') {
      await markInboxProcessed(inboxId, row.clinic_id ? String(row.clinic_id) : null);
      return { ok: true, kind: 'tap_signal_ignored' };
    }
    const inboxProvider = isTutorPaymentProviderId(row.provider) ? row.provider : 'infinitepay';
    if (inboxProvider === 'mercadopago') {
      assertRecebeMercadoPagoPaymentConfirmationUnavailable();
    }
    if (eventType === 'settled') {
      await handleSettledEvent(payload, inboxProvider, row.clinic_id ? String(row.clinic_id) : null);
      await markInboxProcessed(inboxId);
      return { ok: true, kind: 'settled' };
    }
    if (eventType === 'refunded') {
      await handleRefundedEvent(payload, inboxProvider, row.clinic_id ? String(row.clinic_id) : null);
      await markInboxProcessed(inboxId);
      return { ok: true, kind: 'refunded' };
    }
    // paid / redirect / created-with-ids / manual
    if (eventType === 'payment_failed' || eventType === 'canceled' || eventType === 'created') {
      await markInboxProcessed(inboxId);
      return { ok: true, kind: 'ignored_event' };
    }

    const result = await confirmAndRecordTransaction(payload, String(row.source), {
      provider: inboxProvider,
      clinicId: row.clinic_id ? String(row.clinic_id) : null,
    });
    await markInboxProcessed(inboxId, result.clinicId);
    return { ok: true, kind: 'paid', ...result };
  } catch (e: unknown) {
    const msg = (e as Error)?.message || String(e);
    const attempts = nextAttempts;
    const max = Number(row.max_attempts || 8);
    const dead = attempts >= max;
    const backoffMs = Math.min(60 * 60 * 1000, 1000 * 2 ** Math.min(attempts, 8));
    await supabaseAdmin
      .from('hub_payment_webhook_inbox')
      .update({
        status: dead ? 'dead' : 'failed',
        last_error: msg.slice(0, 500),
        next_attempt_at: new Date(Date.now() + backoffMs).toISOString(),
        leased_until: null,
        lease_owner: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', inboxId);
    return { ok: false, reason: msg, dead };
  }
}

async function markInboxProcessed(inboxId: string, clinicId?: string | null) {
  await supabaseAdmin
    .from('hub_payment_webhook_inbox')
    .update({
      status: 'processed',
      clinic_id: clinicId ?? undefined,
      processed_at: new Date().toISOString(),
      leased_until: null,
      lease_owner: null,
      last_error: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', inboxId);
}

async function findIntentByOrderNsu(opts: {
  orderNsu: string;
  provider: TutorPaymentProviderId;
  clinicId?: string | null;
}) {
  let query = supabaseAdmin
    .from('hub_payment_intents')
    .select('*')
    .eq('order_nsu', opts.orderNsu)
    .eq('provider', opts.provider);
  if (opts.clinicId) query = query.eq('clinic_id', opts.clinicId);
  const { data, error } = await query;
  if (error) throw error;
  const rows = data || [];
  if (rows.length > 1) {
    throw new Error('order_nsu ambíguo entre estabelecimentos');
  }
  return rows[0] ?? null;
}

export async function confirmAndRecordTransaction(
  payload: Record<string, unknown>,
  source: string,
  context?: { provider?: TutorPaymentProviderId; clinicId?: string | null },
) {
  const providerId = context?.provider ?? 'infinitepay';
  if (providerId === 'mercadopago') {
    assertRecebeMercadoPagoPaymentConfirmationUnavailable();
  }

  const orderNsu = String(payload.order_nsu || payload.orderNsu || '').trim();
  const transactionNsu = String(payload.transaction_nsu || payload.transactionNsu || '').trim();
  const slug = String(payload.invoice_slug || payload.slug || '').trim();

  if (!orderNsu || !transactionNsu || !slug) {
    throw new Error('missing_check_ids: order_nsu, transaction_nsu e slug são obrigatórios');
  }

  const intent = await findIntentByOrderNsu({
    orderNsu,
    provider: providerId,
    clinicId: context?.clinicId,
  });
  if (!intent) throw new Error('Intent não encontrado para order_nsu');
  if (String(intent.provider) !== 'infinitepay') {
    throw new Error('Confirmação InfinitePay recusada para intent de outro provedor');
  }

  const clinicId = String(intent.clinic_id);
  if (context?.clinicId && context.clinicId !== clinicId) {
    throw new Error('Intent não pertence à clínica informada');
  }
  const versionId = String(intent.provider_config_version_id || '');
  if (!versionId) throw new Error('Intent sem provider_config_version_id');

  const creds = await loadApiKeyForVersion({ clinicId, configVersionId: versionId });
  const provider = getInfinitePayCheckoutAdapter();
  const check = await provider.paymentCheck({
    handle: creds.handle,
    apiKey: creds.apiKey,
    orderNsu,
    transactionNsu,
    slug,
  });

  if (!check.success || !check.paid) {
    throw new Error('payment_check não confirmou paid=true');
  }

  const amountCents = check.amountCents ?? Number(intent.amount_cents);
  const paidAmountCents = check.paidAmountCents ?? amountCents;

  // Dedup txn
  const { data: existingTxn } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('provider', 'infinitepay')
    .eq('transaction_nsu', transactionNsu)
    .maybeSingle();

  let txn = existingTxn;
  if (!txn) {
    const { data: created, error } = await supabaseAdmin
      .from('hub_payment_provider_transactions')
      .insert({
        clinic_id: clinicId,
        provider: 'infinitepay',
        intent_id: intent.id,
        provider_config_version_id: versionId,
        order_nsu: orderNsu,
        transaction_nsu: transactionNsu,
        slug,
        amount_cents: amountCents,
        paid_amount_cents: paidAmountCents,
        capture_method: check.captureMethod,
        installments: check.installments || 1,
        receipt_url: payload.receipt_url ? String(payload.receipt_url) : null,
        provider_status: 'paid',
        accounting_status: 'unallocated',
        raw_check: check.raw,
      })
      .select('*')
      .single();
    if (error) {
      // race unique
      const { data: again } = await supabaseAdmin
        .from('hub_payment_provider_transactions')
        .select('*')
        .eq('clinic_id', clinicId)
        .eq('provider', 'infinitepay')
        .eq('transaction_nsu', transactionNsu)
        .maybeSingle();
      if (!again) throw error;
      txn = again;
    } else {
      txn = created;
    }
  }

  await supabaseAdmin.from('hub_payment_intent_events').insert({
    clinic_id: clinicId,
    intent_id: intent.id,
    provider_transaction_id: txn!.id,
    event_type: 'payment_confirmed',
    details_sanitized: { source, amount_cents: amountCents, paid_amount_cents: paidAmountCents },
  });

  // amount_mismatch: desconto opaco / tamper
  if (amountCents + 1 < Number(intent.amount_cents)) {
    await openPaymentException({
      clinicId,
      intentId: String(intent.id),
      providerTransactionId: String(txn!.id),
      kind: 'amount_mismatch',
      payload: {
        intent_amount_cents: intent.amount_cents,
        check_amount_cents: amountCents,
      },
    });
    await supabaseAdmin
      .from('hub_payment_provider_transactions')
      .update({ accounting_status: 'needs_review', updated_at: new Date().toISOString() })
      .eq('id', txn!.id);
    return { clinicId, transactionId: txn!.id, allocated: false, reason: 'amount_mismatch' };
  }

  const intentStatus = String(intent.status || '');
  const staleStatuses = new Set(['superseded', 'expired', 'cancelled_locally']);
  if (staleStatuses.has(intentStatus)) {
    const compatible = await isStaleLinkStillCompatible({
      clinicId,
      intentId: String(intent.id),
      amountCents: Number(intent.amount_cents),
    });
    if (!compatible) {
      await openPaymentException({
        clinicId,
        intentId: String(intent.id),
        providerTransactionId: String(txn!.id),
        kind: 'stale_link_payment',
        payload: { intent_status: intentStatus, amount_cents: amountCents },
      });
      await supabaseAdmin
        .from('hub_payment_provider_transactions')
        .update({ accounting_status: 'needs_review', updated_at: new Date().toISOString() })
        .eq('id', txn!.id);
      return { clinicId, transactionId: txn!.id, allocated: false, reason: 'stale_link_payment' };
    }
  }

  if (!check.captureMethod) {
    await openPaymentException({
      clinicId,
      intentId: String(intent.id),
      providerTransactionId: String(txn!.id),
      kind: 'allocation_failed',
      payload: { error: 'capture_method_required' },
    });
    await supabaseAdmin
      .from('hub_payment_provider_transactions')
      .update({ accounting_status: 'needs_review', updated_at: new Date().toISOString() })
      .eq('id', txn!.id)
      .eq('clinic_id', clinicId);
    return { clinicId, transactionId: txn!.id, allocated: false, reason: 'capture_method_required' };
  }

  const alloc = await allocateProviderTransaction({
    clinicId,
    providerTransactionId: String(txn!.id),
    captureMethod: check.captureMethod,
  });

  return { clinicId, transactionId: txn!.id, allocated: alloc.ok, alloc };
}

/** Snapshot ainda casa com saldo atual dos mesmos receivables (stale link policy). */
export async function isStaleLinkStillCompatible(opts: {
  clinicId: string;
  intentId: string;
  amountCents: number;
}): Promise<boolean> {
  const { data: allocs } = await supabaseAdmin
    .from('hub_payment_intent_allocations')
    .select('receivable_id, allocated_amount')
    .eq('intent_id', opts.intentId)
    .eq('clinic_id', opts.clinicId);
  if (!allocs?.length) return false;

  let remainingTotal = 0;
  for (const a of allocs) {
    const { data: rec } = await supabaseAdmin
      .from('hub_receivables')
      .select('id, final_amount, status')
      .eq('id', a.receivable_id)
      .eq('clinic_id', opts.clinicId)
      .maybeSingle();
    if (!rec || ['cancelled', 'refunded'].includes(String(rec.status))) return false;
    const { data: paidRows } = await supabaseAdmin
      .from('hub_payments')
      .select('amount')
      .eq('receivable_id', a.receivable_id)
      .eq('status', 'posted');
    const paid = (paidRows || []).reduce((s, p) => s + Number(p.amount || 0), 0);
    const due = Math.round((Number(rec.final_amount) - paid) * 100) / 100;
    if (due + 0.009 < Number(a.allocated_amount)) return false;
    remainingTotal = Math.round((remainingTotal + Math.max(0, due)) * 100) / 100;
  }
  const need = Math.round(opts.amountCents) / 100;
  return remainingTotal + 0.009 >= need;
}

async function handleSettledEvent(
  payload: Record<string, unknown>,
  provider: TutorPaymentProviderId,
  clinicId?: string | null,
) {
  const transactionNsu = String(payload.transaction_nsu || '').trim();
  const orderNsu = String(payload.order_nsu || '').trim();
  if (!transactionNsu && !orderNsu) return;
  let q = supabaseAdmin
    .from('hub_payment_provider_transactions')
    .update({
      provider_settled_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('provider', provider);
  if (clinicId) q = q.eq('clinic_id', clinicId);
  if (transactionNsu) q = q.eq('transaction_nsu', transactionNsu);
  else q = q.eq('order_nsu', orderNsu);
  await q;
}

async function findProviderTransaction(opts: {
  provider: TutorPaymentProviderId;
  clinicId?: string | null;
  transactionNsu?: string;
  orderNsu?: string;
}) {
  let query = supabaseAdmin.from('hub_payment_provider_transactions').select('*').eq('provider', opts.provider);
  if (opts.clinicId) query = query.eq('clinic_id', opts.clinicId);
  if (opts.transactionNsu) query = query.eq('transaction_nsu', opts.transactionNsu);
  else if (opts.orderNsu) query = query.eq('order_nsu', opts.orderNsu);
  else return null;
  const { data, error } = await query;
  if (error) throw error;
  const rows = data || [];
  if (rows.length > 1) throw new Error('Transação ambígua entre estabelecimentos ou provedores');
  return rows[0] ?? null;
}

async function handleRefundedEvent(
  payload: Record<string, unknown>,
  provider: TutorPaymentProviderId,
  clinicId?: string | null,
) {
  const transactionNsu = String(payload.transaction_nsu || '').trim();
  const orderNsu = String(payload.order_nsu || '').trim();
  let row = transactionNsu
    ? await findProviderTransaction({ provider, clinicId, transactionNsu })
    : null;
  if (!row && orderNsu) {
    row = await findProviderTransaction({ provider, clinicId, orderNsu });
  }
  if (!row) return;
  await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .update({ provider_status: 'refund_reported', updated_at: new Date().toISOString() })
    .eq('id', row.id);
  await openPaymentException({
    clinicId: String(row.clinic_id),
    intentId: row.intent_id ? String(row.intent_id) : null,
    providerTransactionId: String(row.id),
    kind: 'external_refund',
    payload: { reported: true },
  });
}

export async function pollRecebeInbox(limit = 10) {
  const now = new Date().toISOString();
  const { data: items } = await supabaseAdmin
    .from('hub_payment_webhook_inbox')
    .select('id')
    .in('status', ['received', 'failed'])
    .lte('next_attempt_at', now)
    .order('created_at', { ascending: true })
    .limit(limit);
  const results = [];
  for (const it of items || []) {
    results.push(await processInboxItem(String(it.id)));
  }
  return results;
}
