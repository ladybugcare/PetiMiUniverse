import { supabaseAdmin } from '../../../config/supabase.js';
import { allocateProviderTransaction } from './recebeAllocateService.js';
import { openPaymentException } from './recebeExceptions.js';
import { assertRecebeCreateAccess } from './recebeEntitlements.js';
import {
  tapConfirmDiverges,
  tapPaymentMethodToCapture,
  type TapPaymentMethod,
} from './recebeTapLogic.js';

export async function confirmTapPayment(opts: {
  clinicId: string;
  intentId: string;
  nsu: string;
  aut?: string | null;
  amountCents?: number | null;
  captureMethod?: string | null;
  installments?: number | null;
  handle?: string | null;
  merchantDocument?: string | null;
  actorUserId?: string | null;
}) {
  await assertRecebeCreateAccess(opts.clinicId);
  const nsu = String(opts.nsu || '').trim();
  if (!nsu) {
    throw Object.assign(new Error('NSU da transação InfiniteTap é obrigatório'), { status: 400 });
  }

  const { data: intent } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('*')
    .eq('id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (!intent) {
    throw Object.assign(new Error('Cobrança InfiniteTap não encontrada'), { status: 404 });
  }
  if (String(intent.channel) !== 'infinite_tap') {
    throw Object.assign(new Error('Intent não é InfiniteTap'), { status: 409 });
  }

  const payload = (intent.request_payload || {}) as Record<string, unknown>;
  const paymentMethod = (String(payload.payment_method || 'credit') === 'debit'
    ? 'debit'
    : 'credit') as TapPaymentMethod;
  const expectedCapture = tapPaymentMethodToCapture(paymentMethod);
  const expectedInstallments = Number(payload.installments || 1);

  const { data: existingTxn } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('provider', 'infinitepay')
    .eq('transaction_nsu', nsu)
    .maybeSingle();
  if (existingTxn) {
    return {
      already: true as const,
      transaction: existingTxn,
      allocated: String(existingTxn.accounting_status) === 'allocated',
    };
  }

  const diverge = tapConfirmDiverges({
    intentAmountCents: Number(intent.amount_cents),
    confirmAmountCents: opts.amountCents,
    expectedCapture,
    confirmCapture: opts.captureMethod,
    expectedInstallments,
    confirmInstallments: opts.installments,
    expectedHandle: payload.handle != null ? String(payload.handle) : null,
    returnHandle: opts.handle,
    expectedDoc: payload.doc_number != null ? String(payload.doc_number) : null,
    returnDoc: opts.merchantDocument,
  });

  const amountCents = Number(intent.amount_cents);
  const { data: created, error } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .insert({
      clinic_id: opts.clinicId,
      provider: 'infinitepay',
      intent_id: intent.id,
      provider_config_version_id: intent.provider_config_version_id,
      order_nsu: intent.order_nsu,
      transaction_nsu: nsu,
      slug: null,
      amount_cents: amountCents,
      paid_amount_cents: amountCents,
      capture_method: expectedCapture,
      installments: expectedInstallments,
      provider_status: 'paid',
      accounting_status: 'unallocated',
      raw_check: {
        source: 'tap_manual_confirm',
        nsu,
        aut: opts.aut ?? null,
        handle: opts.handle ?? null,
        merchant_document: opts.merchantDocument ?? null,
      },
    })
    .select('*')
    .single();
  if (error) {
    const { data: again } = await supabaseAdmin
      .from('hub_payment_provider_transactions')
      .select('*')
      .eq('clinic_id', opts.clinicId)
      .eq('provider', 'infinitepay')
      .eq('transaction_nsu', nsu)
      .maybeSingle();
    if (!again) throw error;
    return {
      already: true as const,
      transaction: again,
      allocated: String(again.accounting_status) === 'allocated',
    };
  }

  await supabaseAdmin.from('hub_payment_intent_events').insert({
    clinic_id: opts.clinicId,
    intent_id: intent.id,
    provider_transaction_id: created.id,
    event_type: 'tap_manual_confirm',
    details_sanitized: {
      confirmed_by: opts.actorUserId ?? null,
      nsu,
      aut: opts.aut ?? null,
      amount_cents: amountCents,
    },
  });

  const stale = ['superseded', 'expired', 'cancelled_locally'].includes(String(intent.status));
  if (diverge || stale) {
    await openPaymentException({
      clinicId: opts.clinicId,
      intentId: String(intent.id),
      providerTransactionId: String(created.id),
      kind: diverge || 'stale_link_payment',
      payload: {
        intent_status: intent.status,
        reason: diverge || 'late_or_cancelled_tap',
      },
    });
    await supabaseAdmin
      .from('hub_payment_provider_transactions')
      .update({ accounting_status: 'needs_review', updated_at: new Date().toISOString() })
      .eq('id', created.id);
    return { already: false as const, transaction: created, allocated: false, reason: diverge || 'needs_review' };
  }

  const alloc = await allocateProviderTransaction({
    clinicId: opts.clinicId,
    providerTransactionId: String(created.id),
    captureMethod: expectedCapture,
    actorUserId: opts.actorUserId,
    requireKnownMethod: true,
  });

  try {
    const { enqueueRecebeInbox } = await import('./recebeInbox.js');
    await enqueueRecebeInbox({
      source: 'tap_manual_confirm',
      clinicId: opts.clinicId,
      eventType: 'tap_manual_confirm',
      payload: {
        order_nsu: intent.order_nsu,
        transaction_nsu: nsu,
        intent_id: intent.id,
        nsu,
        aut: opts.aut ?? null,
      },
    });
  } catch {
    /* inbox é auditoria; a baixa já ocorreu no confirm */
  }

  const { cancelTapHandoffsForIntent } = await import('./recebeTapHandoffService.js');
  await cancelTapHandoffsForIntent(opts.clinicId, String(intent.id)).catch(() => undefined);

  return { already: false as const, transaction: created, allocated: alloc.ok, alloc };
}
