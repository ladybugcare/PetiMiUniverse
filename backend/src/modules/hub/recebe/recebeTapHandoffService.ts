import { supabaseAdmin } from '../../../config/supabase.js';
import { assertRecebeCreateAccess } from './recebeEntitlements.js';
import {
  TAP_HANDOFF_TTL_MS,
  buildInfiniteTapDeeplink,
  buildTapHandoffUrl,
  buildTapReturnUrl,
  generateTapToken,
  hashTapToken,
  type TapPaymentMethod,
} from './recebeTapLogic.js';
import { isRecebeTapFeatureEnabled } from './recebeTapFeatureFlag.js';

export async function expireTapHandoffsLazy(clinicId: string, intentId?: string) {
  let q = supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .update({ status: 'expired', updated_at: new Date().toISOString() })
    .eq('clinic_id', clinicId)
    .eq('status', 'pending')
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

  const { deriveTapReturnCredential, TAP_RETURN_GRACE_MS } = await import('./recebeTapPublicService.js');
  const returnCredential = deriveTapReturnCredential(String(handoff.id));
  const claimedAt = new Date();
  const previousPayload =
    handoff.return_payload && typeof handoff.return_payload === 'object' && !Array.isArray(handoff.return_payload)
      ? (handoff.return_payload as Record<string, unknown>)
      : {};

  const { data: claimed, error } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .update({
      status: 'claimed',
      claimed_at: claimedAt.toISOString(),
      claimed_by_user_id: opts.actorUserId,
      return_payload: {
        ...previousPayload,
        _return_credential_hash: hashTapToken(returnCredential),
        _return_credential_expires_at: new Date(claimedAt.getTime() + TAP_RETURN_GRACE_MS).toISOString(),
      },
      updated_at: claimedAt.toISOString(),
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
    resultUrl: buildTapReturnUrl(String(claimed.id), process.env, returnCredential),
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
  const { recordPublicTapReturn, publicTapReturnPayload } = await import('./recebeTapPublicService.js');
  const recorded = await recordPublicTapReturn({
    handoffId: String(handoff.id),
    credential: null,
    payload: opts.payload,
    authenticatedClinicId: opts.clinicId,
  });
  const { data: updated } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('*')
    .eq('id', handoff.id)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (!updated) {
    throw Object.assign(new Error('Handoff InfiniteTap não está apto para retorno'), { status: 409 });
  }
  updated.return_payload = publicTapReturnPayload(updated.return_payload);
  void recorded;

  return { handoff: updated, allocated: false as const };
}

export async function reissueTapHandoff(opts: {
  clinicId: string;
  intentId: string;
  actorUserId?: string | null;
  expectedHandoffId?: string | null;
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
  const { data: usedBefore } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('id, claimed_at, status')
    .eq('clinic_id', opts.clinicId)
    .eq('intent_id', opts.intentId);
  if ((usedBefore || []).some((row) => row.claimed_at || ['claimed', 'returned'].includes(String(row.status)))) {
    throw Object.assign(new Error('QR já foi lido neste aparelho. Confira o pagamento antes de gerar outro QR.'), {
      status: 409,
      code: 'TAP_HANDOFF_CLAIMED',
    });
  }
  if (opts.expectedHandoffId) {
    const { data: latest } = await supabaseAdmin
      .from('hub_payment_tap_handoffs')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .eq('intent_id', opts.intentId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latest && String(latest.id) !== opts.expectedHandoffId) {
      throw Object.assign(new Error('O QR desta cobrança mudou em outra tela. Atualize o painel antes de gerar outro.'), {
        status: 409,
        code: 'TAP_HANDOFF_CHANGED',
      });
    }
  }
  if (opts.expectedHandoffId) {
    const { data: replaced, error: replaceError } = await supabaseAdmin
      .from('hub_payment_tap_handoffs')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', opts.expectedHandoffId)
      .eq('clinic_id', opts.clinicId)
      .eq('intent_id', opts.intentId)
      .in('status', ['pending', 'expired'])
      .select('id')
      .maybeSingle();
    if (replaceError) throw replaceError;
    if (!replaced) {
      throw Object.assign(new Error('O QR desta cobrança mudou em outra tela. Atualize o painel antes de gerar outro.'), {
        status: 409,
        code: 'TAP_HANDOFF_CHANGED',
      });
    }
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
    .select('id, transaction_nsu, capture_method, installments, accounting_status, amount_cents, provider_status')
    .eq('intent_id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const { publicTapReturnPayload } = await import('./recebeTapPublicService.js');
  const visibleHandoff = handoff
    ? { ...handoff, return_payload: publicTapReturnPayload(handoff.return_payload) }
    : null;
  return { intent, handoff: visibleHandoff, transaction: txn ?? null };
}
