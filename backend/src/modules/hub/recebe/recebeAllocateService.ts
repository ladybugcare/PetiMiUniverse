import { supabaseAdmin } from '../../../config/supabase.js';
import { recalculateReceivableFromPosted } from '../hubFinanceLedger.js';
import { openPaymentException } from './recebeExceptions.js';
import { mapAllocatePaymentMethod } from './recebeTapLogic.js';
import { ledgerNoteForProvider } from './providers/types.js';

export async function allocateProviderTransaction(opts: {
  clinicId: string;
  providerTransactionId: string;
  captureMethod?: 'pix' | 'credit_card' | 'debit_card' | null;
  actorUserId?: string | null;
  /** Mantido por compatibilidade. Método desconhecido nunca é classificado como Pix. */
  requireKnownMethod?: boolean;
}) {
  const method = mapAllocatePaymentMethod(opts.captureMethod, {
    requireKnown: true,
  });
  if (!method) {
    await openPaymentException({
      clinicId: opts.clinicId,
      providerTransactionId: opts.providerTransactionId,
      kind: 'allocation_failed',
      payload: { error: 'capture_method_required' },
    });
    return { ok: false as const, error: 'capture_method_required' };
  }

  const { data: txn } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('provider')
    .eq('id', opts.providerTransactionId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();

  const { data: rpc, error } = await supabaseAdmin.rpc('hub_allocate_provider_transaction', {
    p_clinic_id: opts.clinicId,
    p_provider_transaction_id: opts.providerTransactionId,
    p_payment_method: method,
    p_created_by_user_id: opts.actorUserId ?? null,
    p_notes: ledgerNoteForProvider(txn?.provider ? String(txn.provider) : 'infinitepay'),
  });

  if (error) {
    await openPaymentException({
      clinicId: opts.clinicId,
      providerTransactionId: opts.providerTransactionId,
      kind: 'allocation_failed',
      payload: { error: error.message },
    });
    return { ok: false as const, error: error.message };
  }

  const result = rpc as {
    ok?: boolean;
    accounting_status?: string;
    ledger_payment_ids?: string[];
    unallocated_remaining?: number;
  };

  const status = String(result.accounting_status || '');
  if (status === 'needs_review' || status === 'partially_allocated') {
    await openPaymentException({
      clinicId: opts.clinicId,
      providerTransactionId: opts.providerTransactionId,
      kind: status === 'needs_review' ? 'unallocated_funds' : 'partial_allocation',
      payload: result as unknown as Record<string, unknown>,
    });
  }

  // Sync receivables / bundles / comandas
  const paymentIds = (result.ledger_payment_ids || []).filter(Boolean);
  for (const paymentId of paymentIds) {
    const { data: pay } = await supabaseAdmin
      .from('hub_payments')
      .select('receivable_id')
      .eq('id', paymentId)
      .eq('clinic_id', opts.clinicId)
      .maybeSingle();
    if (pay?.receivable_id) {
      try {
        await recalculateReceivableFromPosted(String(pay.receivable_id));
      } catch (e) {
        await openPaymentException({
          clinicId: opts.clinicId,
          providerTransactionId: opts.providerTransactionId,
          kind: 'sync_failed',
          payload: { receivable_id: pay.receivable_id, error: (e as Error).message },
        });
      }
    }
  }

  return { ok: true as const, result };
}
