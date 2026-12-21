import { createHash, randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../../../config/supabase.js';
import { fetchPostedAndLineRefundByReceivableIds } from '../hubFinanceLedger.js';
import { getClinicInfinitePayConfig, type ProviderPublicConfig } from './recebeConfigService.js';
import { assertRecebeCreateAccess } from './recebeEntitlements.js';
import { expireOpenIntentsLazy } from './recebeIntentService.js';
import {
  assertNoUnresolvedPaymentForSource,
  assertReceivablesBelongToSource,
} from './recebeSourceOwnership.js';
import { isRecebeTapFeatureEnabled } from './recebeTapFeatureFlag.js';
import { issueTapHandoff } from './recebeTapHandoffService.js';
import {
  TAP_INTENT_TTL_MS,
  assertTapChargeParams,
  tapPaymentMethodToCapture,
  type TapPaymentMethod,
} from './recebeTapLogic.js';

function fingerprintOf(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export async function assertTapChannelReady(clinicId: string) {
  if (!isRecebeTapFeatureEnabled()) {
    throw Object.assign(new Error('InfiniteTap desabilitado neste ambiente'), {
      status: 403,
      code: 'RECEBE_TAP_FLAG_DISABLED',
    });
  }
  await assertRecebeCreateAccess(clinicId);
  const config = await getClinicInfinitePayConfig(clinicId);
  const pc = (config?.public_config || {}) as ProviderPublicConfig;
  if (!config || config.status !== 'ready' || !config.current_version_id) {
    throw Object.assign(
      new Error('Configure a InfinitePay em Configurações → Petmi Recebe antes de cobrar'),
      { status: 409, code: 'RECEBE_CONFIG_REQUIRED' },
    );
  }
  if (pc.infinite_tap_enabled !== true) {
    throw Object.assign(new Error('Canal de aproximação desligado nesta clínica'), {
      status: 409,
      code: 'RECEBE_TAP_DISABLED',
    });
  }
  return { config, publicConfig: pc };
}

export async function createTapIntent(opts: {
  clinicId: string;
  sourceId: string;
  receivableIds: string[];
  paymentMethod: TapPaymentMethod;
  installments: number;
  amountCents?: number | null;
  unitId?: string | null;
  guardianId?: string | null;
  actorUserId?: string | null;
}) {
  const { config, publicConfig } = await assertTapChannelReady(opts.clinicId);
  await expireOpenIntentsLazy(opts.clinicId).catch(() => undefined);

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
    sourceType: 'comanda',
    sourceId: opts.sourceId,
    receivableIds: opts.receivableIds,
    receivables,
  });
  await assertNoUnresolvedPaymentForSource({
    clinicId: opts.clinicId,
    sourceType: 'comanda',
    sourceId: opts.sourceId,
  });

  const openRecs = receivables.filter(
    (r) => !['cancelled', 'refunded', 'paid'].includes(String(r.status)),
  );
  if (!openRecs.length) {
    throw Object.assign(new Error('Não há saldo em aberto para cobrar'), { status: 409 });
  }

  const sortedOpenRecs = [...openRecs].sort((a, b) => {
    const ca = String(a.created_at ?? '');
    const cb = String(b.created_at ?? '');
    if (ca !== cb) return ca < cb ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });

  const { postedByRec, lineRefundByRec } = await fetchPostedAndLineRefundByReceivableIds(
    sortedOpenRecs.map((r) => String(r.id)),
  );

  const allocations: Array<{ receivable_id: string; allocated_amount: number; sort_order: number }> =
    [];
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

  const balanceCents = Math.round(total * 100);
  const amountCents =
    opts.amountCents != null && Number.isFinite(opts.amountCents)
      ? Math.round(opts.amountCents)
      : balanceCents;
  if (amountCents > balanceCents) {
    throw Object.assign(new Error('Valor maior que o saldo em aberto'), { status: 409 });
  }
  const installments = opts.paymentMethod === 'debit' ? 1 : Math.max(1, Math.round(opts.installments || 1));
  assertTapChargeParams({
    amountCents,
    paymentMethod: opts.paymentMethod,
    installments,
  });

  const { data: existingOpen } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('source_type', 'comanda')
    .eq('source_id', opts.sourceId)
    .in('status', ['open', 'creating', 'creation_unknown'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingOpen) {
    if (String(existingOpen.channel) === 'checkout_link') {
      throw Object.assign(
        new Error('Há um link de pagamento ativo nesta comanda. Cancele o link antes de cobrar por aproximação.'),
        { status: 409, code: 'RECEBE_LINK_OPEN' },
      );
    }
    throw Object.assign(new Error('Já existe uma cobrança por aproximação em andamento'), {
      status: 409,
      code: 'RECEBE_TAP_OPEN',
      intent_id: existingOpen.id,
    });
  }

  const fingerprint = fingerprintOf({
    clinicId: opts.clinicId,
    sourceType: 'comanda',
    sourceId: opts.sourceId,
    channel: 'infinite_tap',
    allocations,
    amountCents,
    paymentMethod: opts.paymentMethod,
    installments,
  });

  const intentId = randomUUID();
  const validUntil = new Date(Date.now() + TAP_INTENT_TTL_MS).toISOString();
  const requestPayload = {
    channel: 'infinite_tap',
    amount: amountCents,
    payment_method: opts.paymentMethod,
    capture_method: tapPaymentMethodToCapture(opts.paymentMethod),
    installments,
    handle: String(publicConfig.handle || '').replace(/^\$/, ''),
    doc_number: publicConfig.doc_number || null,
    order_id: intentId,
  };

  const { data: intent, error: iErr } = await supabaseAdmin
    .from('hub_payment_intents')
    .insert({
      id: intentId,
      clinic_id: opts.clinicId,
      unit_id: opts.unitId ?? openRecs[0]?.unit_id ?? null,
      guardian_id: opts.guardianId ?? openRecs[0]?.guardian_id ?? null,
      provider: 'infinitepay',
      channel: 'infinite_tap',
      source_type: 'comanda',
      source_id: opts.sourceId,
      status: 'open',
      order_nsu: intentId,
      amount_cents: amountCents,
      currency: 'BRL',
      fingerprint,
      request_payload: requestPayload,
      items_snapshot: allocations,
      checkout_url: null,
      valid_until: validUntil,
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

  await supabaseAdmin.from('hub_payment_intent_events').insert({
    clinic_id: opts.clinicId,
    intent_id: intentId,
    event_type: 'tap_intent_created',
    details_sanitized: {
      amount_cents: amountCents,
      payment_method: opts.paymentMethod,
      installments,
    },
  });

  const handoff = await issueTapHandoff({
    clinicId: opts.clinicId,
    unitId: intent.unit_id,
    intentId,
    actorUserId: opts.actorUserId,
  });

  return { intent, handoff };
}

export async function cancelTapIntent(opts: {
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
  if (String(intent.channel) !== 'infinite_tap') {
    throw Object.assign(new Error('Intent não é InfiniteTap'), { status: 409 });
  }
  if (['cancelled_locally', 'superseded', 'expired'].includes(String(intent.status))) {
    return { intent, already: true as const };
  }

  const { data: txn } = await supabaseAdmin
    .from('hub_payment_provider_transactions')
    .select('id')
    .eq('intent_id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (txn) {
    throw Object.assign(new Error('Não é possível cancelar: o pagamento já foi confirmado'), {
      status: 409,
    });
  }

  const { cancelTapHandoffsForIntent } = await import('./recebeTapHandoffService.js');
  await cancelTapHandoffsForIntent(opts.clinicId, opts.intentId);

  const { data: updated, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .update({ status: 'cancelled_locally', updated_at: new Date().toISOString() })
    .eq('id', opts.intentId)
    .eq('clinic_id', opts.clinicId)
    .select('*')
    .single();
  if (error) throw error;

  await supabaseAdmin.from('hub_payment_intent_events').insert({
    clinic_id: opts.clinicId,
    intent_id: opts.intentId,
    event_type: 'tap_cancelled_locally',
    details_sanitized: { by_user_id: opts.actorUserId ?? null },
  });

  return { intent: updated, already: false as const };
}
