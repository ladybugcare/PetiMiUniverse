import { supabaseAdmin } from '../../../config/supabase.js';
import { allocateProviderTransaction } from './recebeAllocateService.js';
import { openPaymentException, recebeExceptionCategory } from './recebeExceptions.js';
import { assertRecebeCreateAccess } from './recebeEntitlements.js';
import {
  tapConfirmDiverges,
  tapPaymentMethodToCapture,
  type TapPaymentMethod,
} from './recebeTapLogic.js';
import { publicTapReturnPayload } from './recebeTapPublicService.js';

type Txn = Record<string, unknown>;

function conflict(message: string, code: string) {
  return Object.assign(new Error(message), { status: 409, code });
}

async function latestReturnPayload(clinicId: string, intentId: string): Promise<Record<string, unknown>> {
  const { data } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('return_payload, status, created_at')
    .eq('clinic_id', clinicId)
    .eq('intent_id', intentId)
    .order('created_at', { ascending: false });
  const rows = (data || []) as Array<{ return_payload?: unknown; status?: string }>;
  const withData = rows.find((row) => {
    const payload = publicTapReturnPayload(row.return_payload);
    return Boolean(payload.nsu || payload.aut || payload.warning || payload.has_return_conflict || row.status === 'returned');
  });
  const raw = (withData || rows[0])?.return_payload;
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const visible = publicTapReturnPayload(source);
  if (typeof source.merchant_document === 'string') visible.merchant_document = source.merchant_document;
  return visible;
}

async function closeIntentIfAllocated(clinicId: string, intentId: string) {
  const { error } = await supabaseAdmin
    .from('hub_payment_intents')
    .update({ status: 'completed', updated_at: new Date().toISOString() })
    .eq('id', intentId)
    .eq('clinic_id', clinicId)
    .eq('channel', 'infinite_tap')
    .in('status', ['open', 'expired', 'cancelled_locally', 'superseded', 'completed']);
  if (error) {
    console.warn('[recebe] não foi possível encerrar o intent InfiniteTap', error.message);
    return false;
  }
  const { cancelTapHandoffsForIntent } = await import('./recebeTapHandoffService.js');
  await cancelTapHandoffsForIntent(clinicId, intentId).catch(() => undefined);
  return true;
}

function allocationSucceeded(alloc: { ok: boolean; result?: unknown }) {
  if (!alloc.ok) return false;
  const status = String((alloc.result as { accounting_status?: string } | undefined)?.accounting_status || '');
  return status === 'allocated';
}

async function retryAllocation(opts: {
  clinicId: string;
  intentId: string;
  txn: Txn;
  actorUserId?: string | null;
}) {
  const accounting = String(opts.txn.accounting_status);
  if (accounting === 'allocated') {
    await closeIntentIfAllocated(opts.clinicId, opts.intentId);
    return { already: true as const, transaction: opts.txn, allocated: true };
  }
  if (accounting === 'needs_review' || accounting === 'allocated_via_credit') {
    return {
      already: true as const,
      transaction: opts.txn,
      allocated: false,
      reason: 'needs_review',
    };
  }
  if (String(opts.txn.provider_status) === 'refund_reported') {
    return {
      already: true as const,
      transaction: opts.txn,
      allocated: false,
      reason: 'external_refund',
    };
  }

  const { data: openExceptions, error: exceptionError } = await supabaseAdmin
    .from('hub_payment_exceptions')
    .select('kind, provider_transaction_id, intent_id')
    .eq('clinic_id', opts.clinicId)
    .eq('status', 'open')
    .or(`provider_transaction_id.eq.${String(opts.txn.id)},intent_id.eq.${opts.intentId}`);
  if (exceptionError) throw exceptionError;
  const blocked = (openExceptions || []).some((item) => {
    const category = recebeExceptionCategory(String(item.kind));
    if (category === 'nsu_collision') return String(item.intent_id || '') === opts.intentId;
    return (
      String(item.provider_transaction_id || '') === String(opts.txn.id) &&
      ['financial_divergence', 'external_refund'].includes(category)
    );
  });
  if (blocked) {
    return {
      already: true as const,
      transaction: opts.txn,
      allocated: false,
      reason: 'needs_review',
    };
  }

  const captureMethod = opts.txn.capture_method ? String(opts.txn.capture_method) : null;
  if (captureMethod !== 'credit_card' && captureMethod !== 'debit_card') {
    return {
      already: true as const,
      transaction: opts.txn,
      allocated: false,
      reason: 'capture_method_required',
    };
  }

  const alloc = await allocateProviderTransaction({
    clinicId: opts.clinicId,
    providerTransactionId: String(opts.txn.id),
    captureMethod,
    actorUserId: opts.actorUserId,
    requireKnownMethod: true,
  });
  const allocated = allocationSucceeded(alloc);
  if (allocated) await closeIntentIfAllocated(opts.clinicId, opts.intentId);
  return {
    already: true as const,
    transaction: opts.txn,
    allocated,
    reason: allocated ? undefined : alloc.ok ? 'allocation_incomplete' : alloc.error,
    alloc,
  };
}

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

  const { data: intentTxn } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('intent_id', intent.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: existingTxn } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('provider', 'infinitepay')
    .eq('transaction_nsu', nsu)
    .maybeSingle();

  if (existingTxn && String(existingTxn.intent_id || '') !== String(intent.id)) {
    await openPaymentException({
      clinicId: opts.clinicId,
      intentId: String(intent.id),
      providerTransactionId: null,
      kind: 'nsu_collision',
      payload: {
        transaction_nsu: nsu,
        existing_intent_id: existingTxn.intent_id ?? null,
        existing_transaction_id: existingTxn.id,
      },
    });
    throw conflict(
      'Este NSU já está registrado em outra cobrança. A cobrança atual não foi lançada e o caso foi encaminhado para revisão.',
      'TAP_NSU_COLLISION',
    );
  }

  if (intentTxn && String(intentTxn.transaction_nsu) !== nsu) {
    throw conflict(
      'Esta cobrança já tem outro NSU confirmado. Confira o comprovante antes de continuar.',
      'TAP_NSU_MISMATCH',
    );
  }

  if (existingTxn) {
    return retryAllocation({
      clinicId: opts.clinicId,
      intentId: String(intent.id),
      txn: existingTxn,
      actorUserId: opts.actorUserId,
    });
  }

  if (opts.amountCents == null || !opts.captureMethod || opts.installments == null) {
    throw Object.assign(
      new Error('Informe o valor, o meio de pagamento e as parcelas que constam no comprovante'),
      { status: 400, code: 'TAP_RECEIPT_REQUIRED' },
    );
  }

  const returned = await latestReturnPayload(opts.clinicId, String(intent.id));
  let diverge = tapConfirmDiverges({
    intentAmountCents: Number(intent.amount_cents),
    confirmAmountCents: opts.amountCents,
    expectedCapture,
    confirmCapture: opts.captureMethod,
    expectedInstallments,
    confirmInstallments: opts.installments,
    expectedHandle: payload.handle != null ? String(payload.handle) : null,
    returnHandle: opts.handle || (returned.handle != null ? String(returned.handle) : null),
    expectedDoc: payload.doc_number != null ? String(payload.doc_number) : null,
    returnDoc:
      opts.merchantDocument ||
      (typeof returned.merchant_document === 'string' && !returned.merchant_document.startsWith('***')
        ? returned.merchant_document
        : null),
  });

  if (!diverge && returned.nsu && String(returned.nsu).trim() !== nsu) diverge = 'nsu_mismatch';
  if (!diverge && returned.aut && opts.aut && String(returned.aut).trim() !== String(opts.aut).trim()) {
    diverge = 'aut_mismatch';
  }
  if (!diverge && returned.amount != null && String(returned.amount).trim()) {
    const returnedAmount = Number(returned.amount);
    if (Number.isFinite(returnedAmount) && Math.abs(returnedAmount - Number(opts.amountCents)) > 1) {
      diverge = 'amount_mismatch';
    }
  }
  if (!diverge && returned.payment_method) {
    const got = String(returned.payment_method).toLowerCase();
    const expected = paymentMethod;
    if ((got === 'debit' || got === 'debit_card') && expected !== 'debit') diverge = 'method_mismatch';
    if ((got === 'credit' || got === 'credit_card') && expected !== 'credit') diverge = 'method_mismatch';
  }
  if (!diverge && returned.installments != null && String(returned.installments).trim()) {
    if (Number(returned.installments) !== Number(opts.installments)) diverge = 'installments_mismatch';
  }
  if (!diverge && returned.warning) diverge = 'tap_warning';
  if (!diverge && returned.has_return_conflict) diverge = 'tap_return_conflict';

  const amountCents = Number(opts.amountCents);
  const confirmedCapture =
    opts.captureMethod === 'debit' || opts.captureMethod === 'debit_card' ? 'debit_card' : 'credit_card';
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
      capture_method: confirmedCapture,
      installments: Number(opts.installments),
      provider_status: 'paid',
      accounting_status: 'unallocated',
      raw_check: {
        source: 'tap_manual_confirm',
        nsu,
        aut: opts.aut ?? null,
        handle: opts.handle ?? null,
        merchant_document: opts.merchantDocument ?? null,
        receipt_amount_cents: amountCents,
        receipt_capture_method: confirmedCapture,
        receipt_installments: Number(opts.installments),
        expected_amount_cents: Number(intent.amount_cents),
        expected_capture_method: expectedCapture,
        returned_nsu: returned.nsu ?? null,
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
    if (String(again.intent_id || '') !== String(intent.id)) {
      throw conflict(
        'Este NSU já está registrado em outra cobrança. A cobrança atual não foi lançada e o caso foi encaminhado para revisão.',
        'TAP_NSU_COLLISION',
      );
    }
    return retryAllocation({
      clinicId: opts.clinicId,
      intentId: String(intent.id),
      txn: again,
      actorUserId: opts.actorUserId,
    });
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
      capture_method: confirmedCapture,
      installments: Number(opts.installments),
    },
  });

  const stale = ['superseded', 'expired', 'cancelled_locally'].includes(String(intent.status));
  const closed = String(intent.status) === 'completed';
  if (diverge || stale || closed) {
    const reason = diverge || (stale ? 'stale_link_payment' : 'intent_already_completed');
    await openPaymentException({
      clinicId: opts.clinicId,
      intentId: String(intent.id),
      providerTransactionId: String(created.id),
      kind: reason,
      payload: {
        intent_status: intent.status,
        reason,
      },
    });
    await supabaseAdmin
      .from('hub_payment_provider_transactions')
      .update({ accounting_status: 'needs_review', updated_at: new Date().toISOString() })
      .eq('id', created.id);
    return { already: false as const, transaction: created, allocated: false, reason };
  }

  const alloc = await allocateProviderTransaction({
    clinicId: opts.clinicId,
    providerTransactionId: String(created.id),
    captureMethod: confirmedCapture,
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

  const allocated = allocationSucceeded(alloc);
  if (allocated) await closeIntentIfAllocated(opts.clinicId, String(intent.id));

  return {
    already: false as const,
    transaction: created,
    allocated,
    reason: allocated ? undefined : alloc.ok ? 'allocation_incomplete' : alloc.error,
    alloc,
  };
}

/** Registra que o operador conferiu o InfinitePay e não encontrou pagamento para a cobrança iniciada. */
export async function confirmTapNoPayment(opts: {
  clinicId: string;
  intentId: string;
  notes: string;
  actorUserId?: string | null;
}) {
  await assertRecebeCreateAccess(opts.clinicId);
  const notes = String(opts.notes || '').trim();
  if (notes.length < 5) {
    throw Object.assign(new Error('Descreva a conferência feita no aplicativo InfinitePay'), { status: 400 });
  }
  const { data: intent } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, channel, status')
    .eq('id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (!intent || String(intent.channel) !== 'infinite_tap') {
    throw Object.assign(new Error('Cobrança InfiniteTap não encontrada'), { status: 404 });
  }
  const { data: txn } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('id')
    .eq('clinic_id', opts.clinicId)
    .eq('intent_id', opts.intentId)
    .limit(1)
    .maybeSingle();
  if (txn) {
    throw Object.assign(new Error('Esta cobrança já tem pagamento confirmado'), { status: 409 });
  }

  const { data: handoffs, error: handoffError } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('id, return_payload')
    .eq('clinic_id', opts.clinicId)
    .eq('intent_id', opts.intentId);
  if (handoffError) throw handoffError;
  const returnedReceipt = (handoffs || [])
    .map((row) => {
      const payload =
        row.return_payload && typeof row.return_payload === 'object' && !Array.isArray(row.return_payload)
          ? (row.return_payload as Record<string, unknown>)
          : {};
      return {
        handoff_id: String(row.id),
        nsu: typeof payload.nsu === 'string' ? payload.nsu.trim() : '',
        aut: typeof payload.aut === 'string' ? payload.aut.trim() : '',
      };
    })
    .filter((item) => item.nsu || item.aut);

  if (returnedReceipt.length > 0) {
    const { openPaymentException } = await import('./recebeExceptions.js');
    await supabaseAdmin.from('hub_payment_intent_events').insert({
      clinic_id: opts.clinicId,
      intent_id: opts.intentId,
      event_type: 'tap_no_payment_conflict',
      details_sanitized: {
        notes,
        actor_user_id: opts.actorUserId ?? null,
        returned: returnedReceipt,
      },
    });
    const { data: existingException } = await supabaseAdmin
      .from('hub_payment_exceptions')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .eq('intent_id', opts.intentId)
      .eq('kind', 'tap_return_conflict')
      .eq('status', 'open')
      .maybeSingle();
    if (!existingException) {
      await openPaymentException({
        clinicId: opts.clinicId,
        intentId: opts.intentId,
        kind: 'tap_return_conflict',
        payload: {
          reason: 'no_payment_conflicts_with_return',
          notes,
          returned: returnedReceipt,
        },
      });
    }
    return {
      intent_id: opts.intentId,
      released: false as const,
      review: true as const,
    };
  }

  if (String(intent.status) === 'open') {
    await supabaseAdmin
      .from('hub_payment_intents')
      .update({ status: 'cancelled_locally', updated_at: new Date().toISOString() })
      .eq('id', opts.intentId)
      .eq('clinic_id', opts.clinicId)
      .eq('status', 'open');
    const { cancelTapHandoffsForIntent } = await import('./recebeTapHandoffService.js');
    await cancelTapHandoffsForIntent(opts.clinicId, opts.intentId);
  }
  await supabaseAdmin.from('hub_payment_intent_events').insert({
    clinic_id: opts.clinicId,
    intent_id: opts.intentId,
    event_type: 'tap_no_payment_confirmed',
    details_sanitized: { notes, actor_user_id: opts.actorUserId ?? null },
  });
  return { intent_id: opts.intentId, released: true as const };
}

/** Registra estorno feito no app InfinitePay e abre a pendência do fluxo financeiro existente. */
export async function reportTapExternalRefund(opts: {
  clinicId: string;
  intentId: string;
  notes: string;
  actorUserId?: string | null;
}) {
  await assertRecebeCreateAccess(opts.clinicId);
  const notes = String(opts.notes || '').trim();
  if (notes.length < 5) {
    throw Object.assign(new Error('Descreva a evidência do estorno feito na InfinitePay'), { status: 400 });
  }
  const { data: intent } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, channel')
    .eq('id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (!intent || String(intent.channel) !== 'infinite_tap') {
    throw Object.assign(new Error('Cobrança InfiniteTap não encontrada'), { status: 404 });
  }
  const { data: txn } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('intent_id', opts.intentId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!txn) {
    throw Object.assign(new Error('Não há pagamento confirmado para registrar estorno'), { status: 409 });
  }
  if (String(txn.provider_status) !== 'refund_reported') {
    await supabaseAdmin
      .from('hub_payment_provider_transactions')
      .update({ provider_status: 'refund_reported', updated_at: new Date().toISOString() })
      .eq('id', txn.id)
      .eq('clinic_id', opts.clinicId);
  }
  const exception = await openPaymentException({
    clinicId: opts.clinicId,
    intentId: opts.intentId,
    providerTransactionId: String(txn.id),
    kind: 'external_refund',
    payload: { reported: true, source: 'tap_manual_report', notes, actor_user_id: opts.actorUserId ?? null },
  });
  await supabaseAdmin.from('hub_payment_intent_events').insert({
    clinic_id: opts.clinicId,
    intent_id: opts.intentId,
    provider_transaction_id: txn.id,
    event_type: 'tap_external_refund_reported',
    details_sanitized: { notes, actor_user_id: opts.actorUserId ?? null },
  });
  return { transaction_id: txn.id, exception };
}
