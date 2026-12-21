import { supabaseAdmin } from '../../../config/supabase.js';

/**
 * Confere se todos os recebíveis informados pertencem à comanda ou ao lote indicado.
 * Um recebível de outra origem, ou um identificador inexistente, recusa a cobrança.
 */
export async function assertReceivablesBelongToSource(opts: {
  clinicId: string;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
  receivableIds: string[];
  receivables: Array<{ id: unknown; comanda_id?: unknown }>;
}) {
  const requested = [...new Set(opts.receivableIds.map(String))];
  const found = new Set(opts.receivables.map((r) => String(r.id)));
  if (requested.some((id) => !found.has(id))) {
    throw Object.assign(new Error('Há recebível informado que não pertence a esta clínica'), {
      status: 409,
      code: 'RECEBE_RECEIVABLE_SOURCE',
    });
  }

  if (opts.sourceType === 'comanda') {
    const foreign = opts.receivables.some((r) => String(r.comanda_id || '') !== opts.sourceId);
    if (foreign) {
      throw Object.assign(new Error('Há recebível que não pertence à comanda informada'), {
        status: 409,
        code: 'RECEBE_RECEIVABLE_SOURCE',
      });
    }
    return;
  }

  const { data: items, error } = await supabaseAdmin
    .from('hub_charge_bundle_items')
    .select('receivable_id')
    .eq('bundle_id', opts.sourceId)
    .in('receivable_id', requested);
  if (error) throw error;
  const members = new Set((items || []).map((item) => String(item.receivable_id)));
  if (requested.some((id) => !members.has(id))) {
    throw Object.assign(new Error('Há recebível que não pertence ao lote informado'), {
      status: 409,
      code: 'RECEBE_RECEIVABLE_SOURCE',
    });
  }
}

const PENDING_ACCOUNTING = new Set(['unallocated', 'partially_allocated', 'needs_review']);

/** Baixa manual não pode concorrer com cobrança Tap aberta ou com pagamento Tap ainda indefinido. */
export async function assertManualPaymentAllowedForComanda(clinicId: string, comandaId: string) {
  const { data: openTap } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('source_type', 'comanda')
    .eq('source_id', comandaId)
    .eq('channel', 'infinite_tap')
    .in('status', ['open', 'creating', 'creation_unknown'])
    .limit(1);
  if (openTap?.length) {
    throw Object.assign(
      new Error('Há cobrança por aproximação em andamento nesta comanda. Cancele ou conclua essa cobrança antes da baixa manual.'),
      { status: 409, code: 'RECEBE_TAP_OPEN' },
    );
  }
  await assertNoUnresolvedPaymentForSource({ clinicId, sourceType: 'comanda', sourceId: comandaId });
}

/**
 * Cobrança Tap cujo celular já abriu o InfinitePay, mas que terminou sem transação confirmada,
 * pode ter sido paga. Nova cobrança fica bloqueada até a confirmação manual ou até o operador
 * registrar que conferiu o aplicativo e não houve pagamento.
 */
async function assertNoUnconfirmedUsedTap(
  opts: { clinicId: string; sourceType: 'comanda' | 'charge_bundle'; sourceId: string },
  intentIds: string[],
) {
  const { data: tapIntents } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, status, channel')
    .eq('clinic_id', opts.clinicId)
    .in('id', intentIds)
    .eq('channel', 'infinite_tap')
    .in('status', ['open', 'expired', 'cancelled_locally', 'superseded']);
  const candidates = (tapIntents || []).map((intent) => String(intent.id));
  if (!candidates.length) return;

  const { data: handoffs } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('intent_id, status, claimed_at')
    .eq('clinic_id', opts.clinicId)
    .in('intent_id', candidates);
  const used = new Set(
    (handoffs || [])
      .filter((handoff) => handoff.claimed_at || ['claimed', 'returned'].includes(String(handoff.status)))
      .map((handoff) => String(handoff.intent_id)),
  );
  if (!used.size) return;

  const { data: txns } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('intent_id')
    .eq('clinic_id', opts.clinicId)
    .in('intent_id', [...used]);
  for (const txn of txns || []) used.delete(String(txn.intent_id));
  if (!used.size) return;

  const { data: dismissed } = await supabaseAdmin
    .from('hub_payment_intent_events')
    .select('intent_id')
    .eq('clinic_id', opts.clinicId)
    .eq('event_type', 'tap_no_payment_confirmed')
    .in('intent_id', [...used]);
  for (const event of dismissed || []) used.delete(String(event.intent_id));

  if (used.size) {
    throw Object.assign(
      new Error(
        'Há cobrança por aproximação iniciada no celular sem pagamento confirmado. Confirme o pagamento ou registre que o aplicativo InfinitePay não teve pagamento antes de cobrar de novo.',
      ),
      { status: 409, code: 'RECEBE_TAP_PAYMENT_UNCONFIRMED', intent_id: [...used][0] },
    );
  }
}

/**
 * Impede nova cobrança na mesma origem enquanto houver pagamento confirmado
 * sem alocação concluída, em revisão ou com estorno externo ainda não tratado.
 */
export async function assertNoUnresolvedPaymentForSource(opts: {
  clinicId: string;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
}) {
  const { data: intents, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id')
    .eq('clinic_id', opts.clinicId)
    .eq('source_type', opts.sourceType)
    .eq('source_id', opts.sourceId);
  if (error) throw error;
  const ids = (intents || []).map((intent) => String(intent.id));
  if (!ids.length) return;

  await assertNoUnconfirmedUsedTap(opts, ids);

  const { data: txns, error: txnErr } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('id, accounting_status, provider_status')
    .eq('clinic_id', opts.clinicId)
    .in('intent_id', ids);
  if (txnErr) throw txnErr;

  const unresolved = (txns || []).filter(
    (txn) =>
      PENDING_ACCOUNTING.has(String(txn.accounting_status)) ||
      String(txn.provider_status) === 'refund_reported',
  );
  if (!unresolved.length) return;

  const refunded = unresolved.filter((txn) => String(txn.provider_status) === 'refund_reported');
  if (refunded.length) {
    const { data: openRefunds } = await supabaseAdmin
      .from('hub_payment_exceptions')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .eq('kind', 'external_refund')
      .eq('status', 'open')
      .in(
        'provider_transaction_id',
        refunded.map((txn) => String(txn.id)),
      );
    const { data: resolvedRefunds } = await supabaseAdmin
      .from('hub_payment_exceptions')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .eq('kind', 'external_refund')
      .in('status', ['resolved', 'ignored'])
      .in(
        'provider_transaction_id',
        refunded.map((txn) => String(txn.id)),
      );
    if (openRefunds?.length || !resolvedRefunds?.length) {
      throw Object.assign(
        new Error('Há estorno externo pendente de regularização nesta cobrança. Trate a pendência no Financeiro antes de cobrar de novo.'),
        { status: 409, code: 'RECEBE_PAYMENT_UNRESOLVED' },
      );
    }
  }

  if (unresolved.some((txn) => PENDING_ACCOUNTING.has(String(txn.accounting_status)) && String(txn.provider_status) !== 'refund_reported')) {
    throw Object.assign(
      new Error('Há pagamento confirmado pendente de alocação ou revisão nesta cobrança. Regularize antes de cobrar de novo.'),
      { status: 409, code: 'RECEBE_PAYMENT_UNRESOLVED' },
    );
  }
}
