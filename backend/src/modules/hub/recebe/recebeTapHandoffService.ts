import { supabaseAdmin } from '../../../config/supabase.js';
import { assertRecebeCreateAccess } from './recebeEntitlements.js';
import {
  TAP_HANDOFF_TTL_MS,
  buildInfiniteTapDeeplink,
  buildTapHandoffUrl,
  buildTapReturnUrl,
  generateTapToken,
  hashTapToken,
  sanitizeTapReturnPayload,
  type TapPaymentMethod,
} from './recebeTapLogic.js';
import { isRecebeTapFeatureEnabled } from './recebeTapFeatureFlag.js';

export async function expireTapHandoffsLazy(clinicId: string, intentId?: string) {
  let q = supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .update({ status: 'expired', updated_at: new Date().toISOString() })
    .eq('clinic_id', clinicId)
    .in('status', ['pending', 'claimed'])
    .lt('expires_at', new Date().toISOString());
  if (intentId) q = q.eq('intent_id', intentId);
  await q;
}

export async function cancelTapHandoffsForIntent(clinicId: string, intentId: string) {
  await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('clinic_id', clinicId)
    .eq('intent_id', intentId)
    .in('status', ['pending', 'claimed', 'returned']);
}

export async function issueTapHandoff(opts: {
  clinicId: string;
  unitId?: string | null;
  intentId: string;
  actorUserId?: string | null;
}): Promise<{ handoffId: string; token: string; qrUrl: string; expiresAt: string }> {
  await expireTapHandoffsLazy(opts.clinicId, opts.intentId);
  await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('clinic_id', opts.clinicId)
    .eq('intent_id', opts.intentId)
    .eq('status', 'pending');

  const token = generateTapToken();
  const expiresAt = new Date(Date.now() + TAP_HANDOFF_TTL_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .insert({
      clinic_id: opts.clinicId,
      unit_id: opts.unitId ?? null,
      intent_id: opts.intentId,
      created_by_user_id: opts.actorUserId ?? null,
      token_hash: hashTapToken(token),
      status: 'pending',
      expires_at: expiresAt,
    })
    .select('id')
    .single();
  if (error) throw error;
  return {
    handoffId: String(data.id),
    token,
    qrUrl: buildTapHandoffUrl(token),
    expiresAt,
  };
}

async function loadHandoffByToken(token: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('*')
    .eq('token_hash', hashTapToken(token))
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function claimTapHandoff(opts: {
  clinicId: string;
  token: string;
  actorUserId: string;
}) {
  if (!isRecebeTapFeatureEnabled()) {
    throw Object.assign(new Error('InfiniteTap desabilitado neste ambiente'), {
      status: 403,
      code: 'RECEBE_TAP_FLAG_DISABLED',
    });
  }
  await assertRecebeCreateAccess(opts.clinicId);
  const handoff = await loadHandoffByToken(opts.token);
  if (!handoff) {
    throw Object.assign(new Error('Solicitação InfiniteTap não encontrada'), { status: 404 });
  }
  if (String(handoff.clinic_id) !== opts.clinicId) {
    throw Object.assign(new Error('Solicitação InfiniteTap de outra clínica'), {
      status: 403,
      code: 'TAP_HANDOFF_CLINIC',
    });
  }
  if (new Date(String(handoff.expires_at)).getTime() <= Date.now()) {
    await supabaseAdmin
      .from('hub_payment_tap_handoffs')
      .update({ status: 'expired', updated_at: new Date().toISOString() })
      .eq('id', handoff.id)
      .eq('clinic_id', opts.clinicId);
    throw Object.assign(new Error('QR InfiniteTap expirado'), { status: 410, code: 'TAP_HANDOFF_EXPIRED' });
  }
  if (String(handoff.status) !== 'pending') {
    throw Object.assign(new Error('QR InfiniteTap já foi usado'), {
      status: 409,
      code: 'TAP_HANDOFF_CLAIMED',
    });
  }

  const { data: claimed, error } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .update({
      status: 'claimed',
      claimed_at: new Date().toISOString(),
      claimed_by_user_id: opts.actorUserId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', handoff.id)
    .eq('clinic_id', opts.clinicId)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!claimed) {
    throw Object.assign(new Error('QR InfiniteTap já foi usado'), {
      status: 409,
      code: 'TAP_HANDOFF_CLAIMED',
    });
  }

  const { data: intent } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('*')
    .eq('id', claimed.intent_id)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (!intent || String(intent.channel) !== 'infinite_tap' || String(intent.status) !== 'open') {
    throw Object.assign(new Error('Cobrança InfiniteTap não está aberta'), { status: 409 });
  }

  const payload = (intent.request_payload || {}) as Record<string, unknown>;
  const paymentMethod = (String(payload.payment_method || 'credit') === 'debit'
    ? 'debit'
    : 'credit') as TapPaymentMethod;
  const deeplink = buildInfiniteTapDeeplink({
    amountCents: Number(intent.amount_cents),
    paymentMethod,
    installments: Number(payload.installments || 1),
    orderId: String(intent.order_nsu),
    resultUrl: buildTapReturnUrl(String(claimed.id)),
    handle: payload.handle != null ? String(payload.handle) : null,
    docNumber: payload.doc_number != null ? String(payload.doc_number) : null,
  });

  return {
    handoff_id: claimed.id,
    intent_id: intent.id,
    amount_cents: intent.amount_cents,
    payment_method: paymentMethod,
    installments: Number(payload.installments || 1),
    deeplink,
    order_nsu: intent.order_nsu,
  };
}

export async function recordTapReturn(opts: {
  clinicId: string;
  handoffId: string;
  actorUserId: string;
  payload: Record<string, unknown>;
}) {
  await assertRecebeCreateAccess(opts.clinicId);
  const { data: handoff } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('*')
    .eq('id', opts.handoffId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (!handoff) {
    throw Object.assign(new Error('Solicitação InfiniteTap não encontrada'), { status: 404 });
  }
  if (handoff.claimed_by_user_id && String(handoff.claimed_by_user_id) !== opts.actorUserId) {
    throw Object.assign(new Error('Retorno InfiniteTap de outro operador'), { status: 403 });
  }
  const sanitized = sanitizeTapReturnPayload(opts.payload);
  const { data: updated, error } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .update({
      status: 'returned',
      return_payload: sanitized,
      updated_at: new Date().toISOString(),
    })
    .eq('id', handoff.id)
    .eq('clinic_id', opts.clinicId)
    .in('status', ['claimed', 'returned'])
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!updated) {
    throw Object.assign(new Error('Handoff InfiniteTap não está apto para retorno'), { status: 409 });
  }

  await supabaseAdmin.from('hub_payment_intent_events').insert({
    clinic_id: opts.clinicId,
    intent_id: handoff.intent_id,
    event_type: 'tap_return_received',
    details_sanitized: { ...sanitized, allocated: false },
  });

  try {
    const { enqueueRecebeInbox } = await import('./recebeInbox.js');
    await enqueueRecebeInbox({
      source: 'tap_return',
      clinicId: opts.clinicId,
      eventType: 'tap_return',
      payload: {
        ...sanitized,
        order_nsu: sanitized.order_id || null,
        transaction_nsu: sanitized.nsu || null,
        handoff_id: handoff.id,
        intent_id: handoff.intent_id,
      },
    });
  } catch {
    /* inbox é auditoria; o retorno visual não depende dela */
  }

  return { handoff: updated, allocated: false as const };
}

export async function reissueTapHandoff(opts: {
  clinicId: string;
  intentId: string;
  actorUserId?: string | null;
}) {
  await assertRecebeCreateAccess(opts.clinicId);
  const { data: intent } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('*')
    .eq('id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (!intent) {
    throw Object.assign(new Error('Cobrança InfiniteTap não encontrada'), { status: 404 });
  }
  if (String(intent.channel) !== 'infinite_tap' || String(intent.status) !== 'open') {
    throw Object.assign(new Error('Cobrança InfiniteTap não está aberta'), { status: 409 });
  }
  if (new Date(String(intent.valid_until)).getTime() <= Date.now()) {
    throw Object.assign(new Error('Cobrança InfiniteTap expirada'), { status: 410 });
  }
  const { data: activeRows } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('id, status')
    .eq('clinic_id', opts.clinicId)
    .eq('intent_id', opts.intentId)
    .in('status', ['claimed', 'returned'])
    .limit(1);
  if (activeRows?.length) {
    throw Object.assign(new Error('QR já foi lido neste aparelho. Gere uma nova cobrança se precisar.'), {
      status: 409,
      code: 'TAP_HANDOFF_CLAIMED',
    });
  }
  return issueTapHandoff({
    clinicId: opts.clinicId,
    unitId: intent.unit_id,
    intentId: opts.intentId,
    actorUserId: opts.actorUserId,
  });
}

export async function getTapIntentStatus(opts: { clinicId: string; intentId: string }) {
  await expireTapHandoffsLazy(opts.clinicId, opts.intentId);
  const { data: intent, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('*')
    .eq('id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (error) throw error;
  if (!intent) {
    throw Object.assign(new Error('Cobrança InfiniteTap não encontrada'), { status: 404 });
  }

  const { data: handoff } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('id, status, expires_at, claimed_at, return_payload, created_at')
    .eq('intent_id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: txn } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('id, transaction_nsu, capture_method, installments, accounting_status, amount_cents')
    .eq('intent_id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  return { intent, handoff: handoff ?? null, transaction: txn ?? null };
}
