import { supabaseAdmin } from '../../../config/supabase.js';
import { allocateProviderTransaction } from './recebeAllocateService.js';
import { restoreHubCustomerCredit } from '../hubCustomerCredit.js';

export async function openPaymentException(opts: {
  clinicId: string;
  intentId?: string | null;
  providerTransactionId?: string | null;
  kind: string;
  payload?: Record<string, unknown>;
}) {
  // Evita flood: se já existe open do mesmo kind+txn, não duplica
  if (opts.providerTransactionId) {
    const { data: existing } = await supabaseAdmin
      .from('hub_payment_exceptions')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .eq('provider_transaction_id', opts.providerTransactionId)
      .eq('kind', opts.kind)
      .eq('status', 'open')
      .maybeSingle();
    if (existing) return existing;
  }

  const { data, error } = await supabaseAdmin
    .from('hub_payment_exceptions')
    .insert({
      clinic_id: opts.clinicId,
      intent_id: opts.intentId ?? null,
      provider_transaction_id: opts.providerTransactionId ?? null,
      kind: opts.kind,
      status: 'open',
      payload: opts.payload ?? {},
    })
    .select('*')
    .single();
  if (error) {
    console.warn('[recebe] openPaymentException', error);
    return null;
  }
  return data;
}

export async function listOpenExceptions(clinicId: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_payment_exceptions')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data || []).map((item) => ({
    ...item,
    category: recebeExceptionCategory(String(item.kind)),
  }));
}

export type RecebeExceptionCategory =
  | 'allocation_failure'
  | 'financial_divergence'
  | 'nsu_collision'
  | 'external_refund'
  | 'other';

const ALLOCATION_FAILURE_KINDS = new Set([
  'allocation_failed',
  'sync_failed',
  'unallocated_funds',
  'partial_allocation',
]);

const FINANCIAL_DIVERGENCE_KINDS = new Set([
  'amount_mismatch',
  'method_mismatch',
  'installments_mismatch',
  'handle_mismatch',
  'document_mismatch',
  'nsu_mismatch',
  'aut_mismatch',
  'tap_warning',
  'tap_return_conflict',
  'stale_link_payment',
  'intent_already_completed',
  'needs_review',
]);

export function recebeExceptionCategory(kind: string): RecebeExceptionCategory {
  if (ALLOCATION_FAILURE_KINDS.has(kind)) return 'allocation_failure';
  if (FINANCIAL_DIVERGENCE_KINDS.has(kind)) return 'financial_divergence';
  if (kind === 'nsu_collision') return 'nsu_collision';
  if (kind === 'external_refund') return 'external_refund';
  return 'other';
}

export async function resolvePaymentException(opts: {
  clinicId: string;
  exceptionId: string;
  action: 'allocate_now' | 'grant_customer_credit' | 'mark_external_refund_done' | 'writeoff_after_refund';
  actorUserId: string;
  notes?: string | null;
  guardianId?: string | null;
  creditAmount?: number | null;
}) {
  const { data: exc, error } = await supabaseAdmin
    .from('hub_payment_exceptions')
    .select('*')
    .eq('id', opts.exceptionId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (error) throw error;
  if (!exc || exc.status !== 'open') {
    throw Object.assign(new Error('Exception não encontrada ou já resolvida'), { status: 404 });
  }

  let resolution_payment_id: string | null = null;
  let resolution_credit_movement_id: string | null = null;

  if (opts.action === 'allocate_now') {
    const category = recebeExceptionCategory(String(exc.kind));
    if (category === 'external_refund') {
      throw Object.assign(
        new Error('Estorno externo não pode ser resolvido com uma nova alocação de pagamento'),
        { status: 409, code: 'RECEBE_REFUND_NOT_ALLOCATABLE' },
      );
    }
    if (category === 'nsu_collision') {
      throw Object.assign(
        new Error('Colisão de NSU não pode ser resolvida por alocação. Confira as cobranças envolvidas.'),
        { status: 409, code: 'RECEBE_NSU_COLLISION_NOT_ALLOCATABLE' },
      );
    }
    if (category === 'financial_divergence') {
      throw Object.assign(
        new Error('Divergência financeira ainda não resolvida não pode ser lançada por Tentar alocar'),
        { status: 409, code: 'RECEBE_DIVERGENCE_NOT_ALLOCATABLE' },
      );
    }
    if (!exc.provider_transaction_id) {
      throw Object.assign(new Error('Exception sem transação para alocar'), { status: 400 });
    }
    const { data: siblingDivergences, error: siblingError } = await supabaseAdmin
      .from('hub_payment_exceptions')
      .select('id, kind, provider_transaction_id, intent_id')
      .eq('clinic_id', opts.clinicId)
      .eq('status', 'open')
      .or(
        exc.intent_id
          ? `provider_transaction_id.eq.${exc.provider_transaction_id},intent_id.eq.${exc.intent_id}`
          : `provider_transaction_id.eq.${exc.provider_transaction_id}`,
      );
    if (siblingError) throw siblingError;
    if (
      (siblingDivergences || []).some(
        (item) =>
          item.kind === 'nsu_collision' &&
          exc.intent_id &&
          String(item.intent_id || '') === String(exc.intent_id),
      )
    ) {
      throw Object.assign(
        new Error('A cobrança tem colisão de NSU em aberto. A alocação permanece bloqueada.'),
        { status: 409, code: 'RECEBE_OPEN_DIVERGENCE' },
      );
    }
    if (
      (siblingDivergences || []).some(
        (item) =>
          String(item.provider_transaction_id || '') === String(exc.provider_transaction_id) &&
          ['financial_divergence', 'nsu_collision', 'external_refund'].includes(
            recebeExceptionCategory(String(item.kind)),
          ),
      )
    ) {
      throw Object.assign(
        new Error('A transação tem divergência, colisão de NSU ou estorno externo em aberto. A alocação permanece bloqueada.'),
        { status: 409, code: 'RECEBE_OPEN_DIVERGENCE' },
      );
    }
    const { data: txn } = await supabaseAdmin
      .from('hub_payment_provider_transactions')
      .select('id, capture_method, intent_id, provider_status')
      .eq('id', exc.provider_transaction_id)
      .eq('clinic_id', opts.clinicId)
      .maybeSingle();
    if (!txn) {
      throw Object.assign(new Error('Transação da pendência não encontrada'), { status: 404 });
    }
    if (String(txn.provider_status) === 'refund_reported') {
      throw Object.assign(new Error('Transação com estorno externo não pode ser alocada'), { status: 409 });
    }

    let captureMethod = txn.capture_method ? String(txn.capture_method) : '';
    if (!['pix', 'credit_card', 'debit_card'].includes(captureMethod) && txn.intent_id) {
      const { data: intent } = await supabaseAdmin
        .from('hub_payment_intents')
        .select('channel, request_payload')
        .eq('id', txn.intent_id)
        .eq('clinic_id', opts.clinicId)
        .maybeSingle();
      const payload = (intent?.request_payload || {}) as Record<string, unknown>;
      if (intent?.channel === 'infinite_tap') {
        captureMethod = payload.payment_method === 'debit' ? 'debit_card' : payload.payment_method === 'credit' ? 'credit_card' : '';
      } else if (typeof payload.capture_method === 'string') {
        captureMethod = payload.capture_method;
      }
    }
    if (!['pix', 'credit_card', 'debit_card'].includes(captureMethod)) {
      throw Object.assign(
        new Error('Meio de pagamento original não identificado. A pendência permanece aberta e não será lançada como Pix.'),
        { status: 409, code: 'RECEBE_METHOD_UNKNOWN' },
      );
    }

    const alloc = await allocateProviderTransaction({
      clinicId: opts.clinicId,
      providerTransactionId: String(exc.provider_transaction_id),
      captureMethod: captureMethod as 'pix' | 'credit_card' | 'debit_card',
      actorUserId: opts.actorUserId,
      requireKnownMethod: true,
    });
    if (!alloc.ok) {
      throw Object.assign(new Error(alloc.error || 'Falha ao alocar'), { status: 409 });
    }
    const ids = (alloc.result as { ledger_payment_ids?: string[] })?.ledger_payment_ids || [];
    resolution_payment_id = ids[0] || null;
    if (!resolution_payment_id && (alloc.result as { accounting_status?: string }).accounting_status !== 'allocated') {
      throw Object.assign(new Error('Alocação não concluiu — exception permanece aberta'), {
        status: 409,
      });
    }
  } else if (opts.action === 'grant_customer_credit') {
    if (!opts.guardianId || !(opts.creditAmount && opts.creditAmount > 0)) {
      throw Object.assign(new Error('guardianId e creditAmount são obrigatórios'), { status: 400 });
    }
    await restoreHubCustomerCredit({
      clinicId: opts.clinicId,
      guardianId: opts.guardianId,
      amount: opts.creditAmount,
      reason: opts.notes || 'Crédito por divergência Petmi Recebe',
      notes: 'Resolução de exception Petmi Recebe',
      createdByUserId: opts.actorUserId,
    });
    const { data: mov } = await supabaseAdmin
      .from('hub_customer_credit_movements')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .eq('guardian_id', opts.guardianId)
      .eq('direction', 'in')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    resolution_credit_movement_id = mov?.id ? String(mov.id) : null;
    if (!resolution_credit_movement_id) {
      throw Object.assign(new Error('Crédito criado mas id não encontrado'), { status: 500 });
    }
    if (exc.provider_transaction_id) {
      await supabaseAdmin
        .from('hub_payment_provider_transactions')
        .update({
          accounting_status: 'allocated_via_credit',
          updated_at: new Date().toISOString(),
        })
        .eq('id', exc.provider_transaction_id);
    }
  } else if (
    opts.action === 'mark_external_refund_done' ||
    opts.action === 'writeoff_after_refund'
  ) {
    if (!opts.notes || opts.notes.trim().length < 5) {
      throw Object.assign(new Error('Notas obrigatórias para registrar estorno externo'), {
        status: 400,
      });
    }
  } else {
    throw Object.assign(new Error('Ação inválida'), { status: 400 });
  }

  const { data: updated, error: uErr } = await supabaseAdmin
    .from('hub_payment_exceptions')
    .update({
      status: 'resolved',
      resolution_action: opts.action,
      resolution_payment_id,
      resolution_credit_movement_id,
      resolution_notes: opts.notes ?? null,
      resolved_by_user_id: opts.actorUserId,
      resolved_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', opts.exceptionId)
    .select('*')
    .single();
  if (uErr) throw uErr;

  await supabaseAdmin.from('hub_payment_intent_events').insert({
    clinic_id: opts.clinicId,
    intent_id: exc.intent_id ?? null,
    provider_transaction_id: exc.provider_transaction_id ?? null,
    event_type: 'exception_resolved',
    details_sanitized: {
      exception_id: opts.exceptionId,
      action: opts.action,
      kind: exc.kind,
      resolution_payment_id,
      resolution_credit_movement_id,
      actor_user_id: opts.actorUserId,
    },
  });

  return updated;
}
