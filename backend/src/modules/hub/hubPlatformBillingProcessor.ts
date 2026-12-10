/**
 * Fase 1B — Processa inbox SaaS + conciliação independente do Mercado Pago.
 * Distinto do Recebe (tutor).
 */
import { randomUUID } from 'crypto';
import { supabaseAdmin } from '../../config/supabase.js';
import {
  fetchMercadoPagoAuthorizedPayment,
  fetchMercadoPagoPreapproval,
  isAuthorizedPaymentApproved,
  mercadoPagoAccessToken,
  searchMercadoPagoAuthorizedPayments,
  type MercadoPagoAuthorizedPayment,
} from './hubMercadoPago.js';
import { resolveClinicIdFromExternalReference } from './hubPlatformCheckout.js';
import { workerMayCommitEffects } from './hubContractSnapshot.js';
import { applyMercadoPagoPreapproval, getClinicSubscription } from './hubSubscriptionService.js';

export type BillingActorType = 'webhook' | 'sync' | 'reconcile' | 'admin' | 'system' | 'cron';

export type BillingLeaseFence = {
  inboxId: string;
  owner: string;
  generation: number;
};

async function leaseStillHeld(fence?: BillingLeaseFence | null): Promise<boolean> {
  if (!fence) return true;
  const { data } = await supabaseAdmin
    .from('hub_platform_billing_webhook_inbox')
    .select('lease_owner, lease_generation, leased_until')
    .eq('id', fence.inboxId)
    .maybeSingle();
  if (!data) return false;
  const expired =
    data.leased_until != null && new Date(String(data.leased_until)).getTime() < Date.now();
  return workerMayCommitEffects({
    claimedGeneration: fence.generation,
    currentGeneration: Number(data.lease_generation || 0),
    sameOwner: String(data.lease_owner || '') === fence.owner,
    leaseExpired: expired,
  });
}

async function recordPlatformBillingEvent(input: {
  clinicId?: string | null;
  subscriptionId?: string | null;
  checkoutIntentId?: string | null;
  inboxId?: string | null;
  eventType: string;
  details?: Record<string, unknown>;
  correlationId?: string | null;
  fromState?: string | null;
  toState?: string | null;
  actorType?: BillingActorType | null;
}) {
  // Sanitiza: nunca persistir tokens/PII de cartão.
  const details = { ...(input.details || {}) };
  for (const k of Object.keys(details)) {
    if (/token|card|cvv|pan|secret|password/i.test(k)) delete details[k];
  }
  await supabaseAdmin.from('hub_platform_billing_events').insert({
    clinic_id: input.clinicId ?? null,
    subscription_id: input.subscriptionId ?? null,
    checkout_intent_id: input.checkoutIntentId ?? null,
    inbox_id: input.inboxId ?? null,
    event_type: input.eventType,
    details_sanitized: details,
    correlation_id: input.correlationId ?? null,
    from_state: input.fromState ?? null,
    to_state: input.toState ?? null,
    actor_type: input.actorType ?? null,
  });
}

function backoffSeconds(attempts: number): number {
  return Math.min(3600, 15 * 2 ** Math.max(0, attempts - 1));
}

/**
 * Competência: debit_date é canônico (atrasos/retentativas).
 * Sem debit_date → unresolved (registra pagamento, NÃO concede vigência).
 * date_created sozinho é insuficiente para cobranças atrasadas.
 */
export function resolveBillingCompetence(authPay: {
  debit_date?: string | null;
  date_created?: string | null;
}): {
  periodKey: string | null;
  competenceSource: 'debit_date' | 'date_created' | 'unknown';
  unambiguous: boolean;
} {
  if (authPay.debit_date) {
    const key = billingPeriodKeyFromDate(authPay.debit_date);
    if (key) return { periodKey: key, competenceSource: 'debit_date', unambiguous: true };
  }
  // Sem debit_date: não inventar competência a partir de aprovação tardia.
  if (authPay.date_created) {
    const key = billingPeriodKeyFromDate(authPay.date_created);
    if (key) {
      return { periodKey: key, competenceSource: 'date_created', unambiguous: false };
    }
  }
  return { periodKey: null, competenceSource: 'unknown', unambiguous: false };
}

export function billingPeriodKeyFromDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function derivePaymentOutcome(authPay: MercadoPagoAuthorizedPayment): string {
  const paySt = String(authPay.payment?.status || '').toLowerCase();
  const st = String(authPay.status || '').toLowerCase();
  if (paySt === 'charged_back' || st.includes('chargeback')) return 'charged_back';
  if (paySt === 'refunded') return 'refunded';
  if (paySt === 'partially_refunded') return 'partial_refund';
  if (isAuthorizedPaymentApproved(authPay)) return 'approved';
  if (paySt === 'rejected' || paySt === 'cancelled' || st === 'recycling') return 'rejected';
  if (st === 'pending' || st === 'waiting_for_payment') return 'pending';
  return 'unknown';
}

function providerEnv(): 'test' | 'prod' | 'unknown' {
  const t = mercadoPagoAccessToken();
  if (!t) return 'unknown';
  return t.startsWith('TEST-') ? 'test' : 'prod';
}

async function quarantineInbox(id: string, lastError: string) {
  await supabaseAdmin
    .from('hub_platform_billing_webhook_inbox')
    .update({
      status: 'quarantine',
      last_error: lastError.slice(0, 2000),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);
  console.error('[hub-billing] quarantine', id, lastError);
}

async function failInbox(id: string, attempts: number, maxAttempts: number, lastError: string) {
  const dead = attempts >= maxAttempts;
  const next = new Date(Date.now() + backoffSeconds(attempts) * 1000).toISOString();
  await supabaseAdmin
    .from('hub_platform_billing_webhook_inbox')
    .update({
      status: dead ? 'dead' : 'failed',
      last_error: lastError.slice(0, 2000),
      next_attempt_at: next,
      leased_until: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);
  if (dead) console.error('[hub-billing] dead-letter', id, lastError);
}

/**
 * Espelha cobrança (sempre, inclusive duplicata de competência / estorno)
 * e estende vigência só uma vez por payment_id e por competência.
 * Estorno/chargeback: registra outcome; NÃO reduz vigência (política comercial pendente).
 */
export async function upsertAndApplyBillingPayment(input: {
  clinicId: string;
  subscriptionId: string | null;
  mpPreapprovalId: string;
  authPay: MercadoPagoAuthorizedPayment;
  correlationId?: string;
  actorType?: BillingActorType;
  leaseFence?: BillingLeaseFence | null;
}): Promise<{
  appliedPeriod: boolean;
  approved: boolean;
  outcome: string;
  effectsStatus: string;
}> {
  const outcome = derivePaymentOutcome(input.authPay);
  const approved = outcome === 'approved';
  const authId = String(input.authPay.id);
  const payId =
    input.authPay.payment?.id != null ? String(input.authPay.payment.id) : null;
  const { periodKey, competenceSource, unambiguous } = resolveBillingCompetence(input.authPay);
  const amountCents =
    input.authPay.transaction_amount != null
      ? Math.round(Number(input.authPay.transaction_amount) * 100)
      : null;
  const now = new Date().toISOString();
  const correlationId = input.correlationId || randomUUID();

  const { data: existing } = await supabaseAdmin
    .from('hub_platform_billing_payments')
    .select(
      'id, period_applied, payment_outcome, status, commercial_effects_status, period_target_end',
    )
    .eq('mp_authorized_payment_id', authId)
    .maybeSingle();

  const prevOutcome = existing?.payment_outcome || existing?.status || null;

  if (!existing) {
    const { error } = await supabaseAdmin.from('hub_platform_billing_payments').insert({
      clinic_id: input.clinicId,
      subscription_id: input.subscriptionId,
      mp_preapproval_id: input.mpPreapprovalId,
      mp_authorized_payment_id: authId,
      mp_payment_id: payId,
      status: String(input.authPay.status || 'unknown'),
      payment_outcome: outcome,
      competence_source: competenceSource,
      amount_cents: amountCents,
      currency: String(input.authPay.currency_id || 'BRL'),
      billing_period_key: periodKey,
      provider_env: providerEnv(),
      commercial_effects_status: 'none',
      raw_snapshot: {
        id: input.authPay.id,
        status: input.authPay.status,
        preapproval_id: input.authPay.preapproval_id,
        transaction_amount: input.authPay.transaction_amount,
        currency_id: input.authPay.currency_id,
        debit_date: input.authPay.debit_date,
        date_created: input.authPay.date_created,
        payment: input.authPay.payment
          ? { id: input.authPay.payment.id, status: input.authPay.payment.status }
          : null,
      },
      period_applied: false,
      created_at: now,
      updated_at: now,
    });
    if (error && error.code !== '23505') throw error;
  } else {
    await supabaseAdmin
      .from('hub_platform_billing_payments')
      .update({
        status: String(input.authPay.status || 'unknown'),
        payment_outcome: outcome,
        competence_source: competenceSource,
        mp_payment_id: payId,
        updated_at: now,
      })
      .eq('mp_authorized_payment_id', authId);
  }

  if (prevOutcome && prevOutcome !== outcome) {
    await recordPlatformBillingEvent({
      clinicId: input.clinicId,
      subscriptionId: input.subscriptionId,
      eventType: 'payment_outcome_changed',
      correlationId,
      actorType: input.actorType || 'system',
      fromState: String(prevOutcome),
      toState: outcome,
      details: {
        mp_authorized_payment_id: authId,
        billing_period_key: periodKey,
        recorded_despite_period_paid: true,
      },
    });
  }

  if (outcome === 'refunded' || outcome === 'partial_refund' || outcome === 'charged_back') {
    await recordPlatformBillingEvent({
      clinicId: input.clinicId,
      subscriptionId: input.subscriptionId,
      eventType: `payment_${outcome}`,
      correlationId,
      actorType: input.actorType || 'system',
      toState: outcome,
      details: { mp_authorized_payment_id: authId, billing_period_key: periodKey },
    });
    return { appliedPeriod: false, approved: false, outcome, effectsStatus: 'none' };
  }

  if (!approved) return { appliedPeriod: false, approved: false, outcome, effectsStatus: 'none' };

  // Competência ambígua: registra evidência, NÃO concede vigência.
  if (!unambiguous || !periodKey) {
    await supabaseAdmin
      .from('hub_platform_billing_payments')
      .update({
        commercial_effects_status: 'competence_unresolved',
        updated_at: now,
      })
      .eq('mp_authorized_payment_id', authId);
    await recordPlatformBillingEvent({
      clinicId: input.clinicId,
      eventType: 'competence_unresolved',
      correlationId,
      actorType: input.actorType || 'system',
      details: {
        mp_authorized_payment_id: authId,
        competence_source: competenceSource,
        billing_period_key: periodKey,
      },
    });
    return {
      appliedPeriod: false,
      approved: true,
      outcome,
      effectsStatus: 'competence_unresolved',
    };
  }

  const { data: alreadyPeriod } = await supabaseAdmin
    .from('hub_platform_billing_payments')
    .select('id, mp_authorized_payment_id')
    .eq('clinic_id', input.clinicId)
    .eq('billing_period_key', periodKey)
    .eq('period_applied', true)
    .maybeSingle();

  const { data: thisRow } = await supabaseAdmin
    .from('hub_platform_billing_payments')
    .select('id, period_applied, commercial_effects_status, period_target_end')
    .eq('mp_authorized_payment_id', authId)
    .maybeSingle();

  // Recuperação: period_applied sem vigência aplicada (crash mid-flight).
  if (thisRow?.period_applied && thisRow.period_target_end) {
    const effects = String(thisRow.commercial_effects_status || '');
    if (effects === 'period_pending' || effects === 'period_applied' || effects === 'activation_pending') {
      await completePeriodAndActivation({
        clinicId: input.clinicId,
        subscriptionId: input.subscriptionId,
        authId,
        periodKey,
        competenceSource,
        toPeriod: String(thisRow.period_target_end),
        correlationId,
        actorType: input.actorType || 'system',
        fromPeriod: null,
      });
      return { appliedPeriod: true, approved: true, outcome, effectsStatus: 'complete' };
    }
    if (effects === 'complete') {
      return { appliedPeriod: false, approved: true, outcome, effectsStatus: 'complete' };
    }
  }

  if (thisRow?.period_applied || alreadyPeriod) {
    if (
      alreadyPeriod &&
      String(alreadyPeriod.mp_authorized_payment_id) !== authId &&
      !thisRow?.period_applied
    ) {
      await recordPlatformBillingEvent({
        clinicId: input.clinicId,
        eventType: 'duplicate_payment_same_competence',
        correlationId,
        actorType: input.actorType || 'system',
        details: {
          mp_authorized_payment_id: authId,
          existing_period_payment_id: alreadyPeriod.mp_authorized_payment_id,
          billing_period_key: periodKey,
        },
      });
    }
    return {
      appliedPeriod: false,
      approved: true,
      outcome,
      effectsStatus: String(thisRow?.commercial_effects_status || 'period_applied'),
    };
  }

  if (!(await leaseStillHeld(input.leaseFence))) {
    await recordPlatformBillingEvent({
      clinicId: input.clinicId,
      eventType: 'lease_lost_skipped_period',
      correlationId,
      actorType: input.actorType || 'system',
      details: { mp_authorized_payment_id: authId },
    });
    return { appliedPeriod: false, approved: true, outcome, effectsStatus: 'lease_lost' };
  }

  const sub = await getClinicSubscription(input.clinicId);
  const fromPeriod = sub?.current_period_end ?? null;
  const base = fromPeriod ? new Date(fromPeriod) : new Date();
  const next = new Date(base.getTime());
  next.setUTCMonth(next.getUTCMonth() + 1);
  const toPeriod = next.toISOString();

  // Apply atômico com lease (RPC 212). Sem fence → fallback legado só sem inbox.
  if (input.leaseFence) {
    const { data: applied, error: rpcErr } = await supabaseAdmin.rpc(
      'hub_platform_apply_period_with_lease',
      {
        p_inbox_id: input.leaseFence.inboxId,
        p_lease_owner: input.leaseFence.owner,
        p_lease_generation: input.leaseFence.generation,
        p_auth_payment_id: authId,
        p_clinic_id: input.clinicId,
        p_period_end: toPeriod,
      },
    );
    if (rpcErr && !String(rpcErr.message || '').includes('hub_platform_apply_period_with_lease')) {
      throw rpcErr;
    }
    if (rpcErr || applied !== true) {
      await recordPlatformBillingEvent({
        clinicId: input.clinicId,
        eventType: 'lease_lost_atomic_period_skipped',
        correlationId,
        actorType: input.actorType || 'system',
        details: { mp_authorized_payment_id: authId },
      });
      return { appliedPeriod: false, approved: true, outcome, effectsStatus: 'lease_lost' };
    }
    await recordPlatformBillingEvent({
      clinicId: input.clinicId,
      subscriptionId: input.subscriptionId,
      eventType: 'period_extended',
      correlationId,
      actorType: input.actorType || 'system',
      fromState: fromPeriod,
      toState: toPeriod,
      details: {
        mp_authorized_payment_id: authId,
        billing_period_key: periodKey,
        competence_source: competenceSource,
        atomic_lease: true,
      },
    });
    await supabaseAdmin
      .from('hub_platform_billing_payments')
      .update({ commercial_effects_status: 'activation_pending', updated_at: now })
      .eq('mp_authorized_payment_id', authId);
    return { appliedPeriod: true, approved: true, outcome, effectsStatus: 'activation_pending' };
  }

  // Fallback sem inbox (reconcile sweep): unique parcial sem lease.
  await supabaseAdmin
    .from('hub_platform_billing_payments')
    .update({
      period_target_end: toPeriod,
      commercial_effects_status: 'period_pending',
      updated_at: now,
    })
    .eq('mp_authorized_payment_id', authId)
    .eq('period_applied', false);

  const { data: marked, error: markErr } = await supabaseAdmin
    .from('hub_platform_billing_payments')
    .update({ period_applied: true, updated_at: now })
    .eq('mp_authorized_payment_id', authId)
    .eq('period_applied', false)
    .select('id')
    .maybeSingle();
  if (markErr && markErr.code === '23505') {
    return { appliedPeriod: false, approved: true, outcome, effectsStatus: 'period_applied' };
  }
  if (markErr) throw markErr;
  if (!marked) {
    return { appliedPeriod: false, approved: true, outcome, effectsStatus: 'period_pending' };
  }

  await completePeriodAndActivation({
    clinicId: input.clinicId,
    subscriptionId: input.subscriptionId,
    authId,
    periodKey,
    competenceSource,
    toPeriod,
    correlationId,
    actorType: input.actorType || 'system',
    fromPeriod,
  });

  return { appliedPeriod: true, approved: true, outcome, effectsStatus: 'complete' };
}

async function completePeriodAndActivation(input: {
  clinicId: string;
  subscriptionId: string | null;
  authId: string;
  periodKey: string;
  competenceSource: string;
  toPeriod: string;
  correlationId: string;
  actorType: BillingActorType;
  fromPeriod: string | null;
}) {
  const now = new Date().toISOString();
  await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update({ current_period_end: input.toPeriod, updated_at: now })
    .eq('clinic_id', input.clinicId);

  await supabaseAdmin
    .from('hub_platform_billing_payments')
    .update({ commercial_effects_status: 'period_applied', updated_at: now })
    .eq('mp_authorized_payment_id', input.authId);

  await recordPlatformBillingEvent({
    clinicId: input.clinicId,
    subscriptionId: input.subscriptionId,
    eventType: 'period_extended',
    correlationId: input.correlationId,
    actorType: input.actorType,
    fromState: input.fromPeriod,
    toState: input.toPeriod,
    details: {
      mp_authorized_payment_id: input.authId,
      billing_period_key: input.periodKey,
      competence_source: input.competenceSource,
    },
  });

  // Ativação: marca pending; reconcile/sweep completa (dedupe de pagamento ≠ efeitos completos).
  const sub = await getClinicSubscription(input.clinicId);
  if (sub && sub.status !== 'active' && sub.mp_preapproval_id) {
    await supabaseAdmin
      .from('hub_platform_billing_payments')
      .update({ commercial_effects_status: 'activation_pending', updated_at: now })
      .eq('mp_authorized_payment_id', input.authId);
  } else {
    await supabaseAdmin
      .from('hub_platform_billing_payments')
      .update({ commercial_effects_status: 'complete', updated_at: now })
      .eq('mp_authorized_payment_id', input.authId);
  }
}

/** Evita leitura remota stale rebaixar authorized→pending (sem timestamp confiável do MP). */
export function shouldApplyRemotePreapprovalStatus(
  previousStatus: string | null | undefined,
  nextStatus: string,
): boolean {
  const prev = String(previousStatus || '').toLowerCase();
  const next = String(nextStatus || '').toLowerCase();
  if (!prev || prev === next) return true;
  if (['cancelled', 'canceled'].includes(next)) return true;
  if (['cancelled', 'canceled'].includes(prev)) return false;
  if (prev === 'authorized' && next === 'pending') return false;
  return true;
}

async function mirrorPreapprovalStatus(input: {
  clinicId: string;
  remote: { id: string; status: string; external_reference?: string | null; init_point?: string; sandbox_init_point?: string };
}): Promise<{ statusChanged: boolean; previousStatus: string | null; applied: boolean }> {
  const mpStatus = String(input.remote.status || '').toLowerCase();
  const now = new Date().toISOString();
  const { data: prev } = await supabaseAdmin
    .from('hub_platform_preapprovals')
    .select('last_remote_status, mp_status_version')
    .eq('mp_preapproval_id', input.remote.id)
    .maybeSingle();

  const previousStatus = prev?.last_remote_status ? String(prev.last_remote_status) : null;
  const applied = shouldApplyRemotePreapprovalStatus(previousStatus, mpStatus);
  if (!applied) {
    await supabaseAdmin
      .from('hub_platform_preapprovals')
      .update({ last_reconciled_at: now, updated_at: now })
      .eq('mp_preapproval_id', input.remote.id);
    return { statusChanged: false, previousStatus, applied: false };
  }

  const statusChanged = previousStatus !== mpStatus;
  const nextVersion = statusChanged
    ? Number(prev?.mp_status_version || 0) + 1
    : Number(prev?.mp_status_version || 0);
  const expectedVersion = Number(prev?.mp_status_version || 0);

  // Upsert + guarda de versão: writer com versão antiga não sobrescreve writer mais novo.
  const { data: existing } = await supabaseAdmin
    .from('hub_platform_preapprovals')
    .select('id')
    .eq('mp_preapproval_id', input.remote.id)
    .maybeSingle();

  const payload = {
    clinic_id: input.clinicId,
    mp_preapproval_id: input.remote.id,
    external_reference: input.remote.external_reference || input.clinicId,
    provider_env: providerEnv(),
    status: mpStatus,
    last_remote_status: mpStatus,
    mp_status_version: nextVersion,
    last_reconciled_at: now,
    init_point: input.remote.init_point || null,
    sandbox_init_point: input.remote.sandbox_init_point || null,
    chargeable_current: ['pending', 'authorized', 'paused'].includes(mpStatus),
    updated_at: now,
    raw_snapshot: {
      id: input.remote.id,
      status: input.remote.status,
      external_reference: input.remote.external_reference,
    },
  };

  if (!existing) {
    await supabaseAdmin.from('hub_platform_preapprovals').insert(payload);
  } else {
    await supabaseAdmin
      .from('hub_platform_preapprovals')
      .update(payload)
      .eq('mp_preapproval_id', input.remote.id)
      .eq('mp_status_version', expectedVersion);
  }

  return { statusChanged, previousStatus, applied: true };
}

/**
 * Ativação paga: authorized + cobrança aprovada.
 * Conciliação sempre reconsulta a API (não confia no payload do webhook).
 */
export async function reconcilePreapprovalWithPayments(input: {
  preapprovalId: string;
  inboxId?: string | null;
  actorType?: BillingActorType;
  correlationId?: string;
  leaseFence?: BillingLeaseFence | null;
}): Promise<{ clinicId: string | null; activated: boolean }> {
  const correlationId = input.correlationId || randomUUID();
  const actorType = input.actorType || 'system';
  const remote = await fetchMercadoPagoPreapproval(input.preapprovalId);
  const clinicId = await resolveClinicIdFromExternalReference(remote.external_reference ?? null);
  if (!clinicId) {
    throw Object.assign(new Error('external_reference sem clínica associada'), {
      quarantine: true,
    });
  }

  const mpStatus = String(remote.status || '').toLowerCase();
  const now = new Date().toISOString();
  const mirror = await mirrorPreapprovalStatus({ clinicId, remote });

  if (mirror.statusChanged) {
    await recordPlatformBillingEvent({
      clinicId,
      inboxId: input.inboxId,
      eventType: 'preapproval_status_mirrored',
      correlationId,
      actorType,
      fromState: mirror.previousStatus,
      toState: mpStatus,
      details: { preapproval_id: remote.id },
    });
  }

  let hasApprovedPayment = false;
  // Inclui cancelled históricos para registrar estornos/chargebacks ainda visíveis.
  if (['authorized', 'paused', 'cancelled', 'canceled'].includes(mpStatus)) {
    try {
      const invoices = await searchMercadoPagoAuthorizedPayments({
        preapprovalId: remote.id,
        limit: 12,
      });
      const sub = await getClinicSubscription(clinicId);
      for (const inv of invoices) {
        const result = await upsertAndApplyBillingPayment({
          clinicId,
          subscriptionId: sub?.id ?? null,
          mpPreapprovalId: remote.id,
          authPay: inv,
          correlationId,
          actorType,
          leaseFence: input.leaseFence,
        });
        if (result.approved) hasApprovedPayment = true;
      }
    } catch (e) {
      console.warn('[hub-billing] authorized_payments search', (e as Error).message);
    }
  }

  const subBefore = await getClinicSubscription(clinicId);

  if (mpStatus === 'authorized' && hasApprovedPayment) {
    if (!(await leaseStillHeld(input.leaseFence))) {
      await recordPlatformBillingEvent({
        clinicId,
        eventType: 'lease_lost_skipped_activation',
        correlationId,
        actorType,
        details: { preapproval_id: remote.id },
      });
      return { clinicId, activated: false };
    }
    await applyMercadoPagoPreapproval({
      preapprovalId: remote.id,
      status: 'authorized',
      externalReference: remote.external_reference ?? null,
      nextPaymentDate: remote.next_payment_date ?? null,
    });
    await supabaseAdmin
      .from('hub_platform_billing_payments')
      .update({
        commercial_effects_status: 'complete',
        updated_at: now,
      })
      .eq('clinic_id', clinicId)
      .eq('mp_preapproval_id', remote.id)
      .in('commercial_effects_status', ['activation_pending', 'period_applied', 'period_pending']);
    await recordPlatformBillingEvent({
      clinicId,
      inboxId: input.inboxId,
      eventType: 'subscription_activated_with_payment',
      correlationId,
      actorType,
      fromState: subBefore?.status ?? null,
      toState: 'active',
      details: { preapproval_id: remote.id },
    });
    return { clinicId, activated: true };
  }

  if (mpStatus === 'authorized' && !hasApprovedPayment) {
    if (
      subBefore &&
      subBefore.status !== 'active' &&
      subBefore.status !== 'beta' &&
      subBefore.status !== 'trialing'
    ) {
      await supabaseAdmin
        .from('clinic_hub_subscriptions')
        .update({
          mp_preapproval_id: remote.id,
          status: 'pending_payment',
          updated_at: now,
        })
        .eq('clinic_id', clinicId);
    } else if (subBefore) {
      await supabaseAdmin
        .from('clinic_hub_subscriptions')
        .update({ mp_preapproval_id: remote.id, updated_at: now })
        .eq('clinic_id', clinicId);
    }
    await recordPlatformBillingEvent({
      clinicId,
      inboxId: input.inboxId,
      eventType: 'preapproval_authorized_awaiting_first_payment',
      correlationId,
      actorType,
      fromState: subBefore?.status ?? null,
      toState: 'pending_payment',
      details: { preapproval_id: remote.id },
    });
    return { clinicId, activated: false };
  }

  // paused/cancelled: espelho comercial sem invalidar período já pago
  if (mirror.statusChanged || ['paused', 'cancelled', 'canceled'].includes(mpStatus)) {
    await applyMercadoPagoPreapproval({
      preapprovalId: remote.id,
      status: remote.status,
      externalReference: remote.external_reference ?? null,
      nextPaymentDate: remote.next_payment_date ?? null,
    });
  }
  return { clinicId, activated: false };
}

/** Recupera leases expirados (crash mid-processing). */
export async function recoverStaleBillingInboxLeases(): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_billing_webhook_inbox')
    .update({
      status: 'failed',
      last_error: 'lease_expired_recovered',
      next_attempt_at: new Date().toISOString(),
      leased_until: null,
      updated_at: new Date().toISOString(),
    })
    .eq('status', 'processing')
    .lt('leased_until', new Date().toISOString())
    .select('id');
  if (error) {
    if (String(error.message || '').includes('hub_platform_billing_webhook_inbox')) return 0;
    throw error;
  }
  return (data || []).length;
}

/**
 * Conciliação INDEPENDENTE da inbox: varre estado local e reconsulta o MP.
 * Cobre assinaturas vigentes, intents em voo, preapprovals chargeable e orphans ambíguos.
 */
export async function runPlatformBillingReconcileSweep(input?: {
  limit?: number;
  actorType?: BillingActorType;
}): Promise<{
  recoveredLeases: number;
  reconciled: number;
  quarantined: number;
  errors: string[];
}> {
  const limit = input?.limit ?? 40;
  const actorType = input?.actorType || 'reconcile';
  const errors: string[] = [];
  let reconciled = 0;
  let quarantined = 0;
  const recoveredLeases = await recoverStaleBillingInboxLeases();
  const seen = new Set<string>();

  const enqueueUnique = async (preapprovalId: string) => {
    if (!preapprovalId || seen.has(preapprovalId)) return;
    seen.add(preapprovalId);
    try {
      await reconcilePreapprovalWithPayments({
        preapprovalId,
        actorType,
        correlationId: `reconcile:${preapprovalId}:${Date.now()}`,
      });
      reconciled += 1;
    } catch (e) {
      const msg = (e as Error).message || 'reconcile_failed';
      if ((e as { quarantine?: boolean }).quarantine) {
        quarantined += 1;
        await recordPlatformBillingEvent({
          eventType: 'reconcile_orphan_ambiguous',
          actorType,
          details: { preapproval_id: preapprovalId, error: msg },
        });
      } else {
        errors.push(`${preapprovalId}: ${msg}`);
      }
    }
  };

  // 1) Intents mp_submitted / outcome_unknown
  const { data: intents } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .select('mp_preapproval_id, state, id, clinic_id')
    .in('state', ['mp_submitted', 'outcome_unknown'])
    .limit(limit);
  for (const row of intents || []) {
    if (row.mp_preapproval_id) await enqueueUnique(String(row.mp_preapproval_id));
    else {
      quarantined += 1;
      await recordPlatformBillingEvent({
        clinicId: row.clinic_id,
        checkoutIntentId: row.id,
        eventType: 'reconcile_intent_without_preapproval',
        actorType,
        details: { state: row.state },
      });
    }
  }

  // 2) Assinaturas com ponteiro MP (vigentes / inadimplentes / pendentes / suspensas)
  const { data: subs } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .select('mp_preapproval_id, status, clinic_id')
    .not('mp_preapproval_id', 'is', null)
    .in('status', ['active', 'past_due', 'pending_payment', 'suspended'])
    .limit(limit);
  for (const row of subs || []) {
    if (row.mp_preapproval_id) await enqueueUnique(String(row.mp_preapproval_id));
  }

  // 3) Preapprovals históricos ainda chargeable_current
  const { data: pres } = await supabaseAdmin
    .from('hub_platform_preapprovals')
    .select('mp_preapproval_id, clinic_id')
    .eq('chargeable_current', true)
    .limit(limit);
  for (const row of pres || []) {
    if (row.mp_preapproval_id) await enqueueUnique(String(row.mp_preapproval_id));
  }

  // 4) Pagamentos com efeitos comerciais incompletos (dedupe ≠ completo)
  const { data: incomplete } = await supabaseAdmin
    .from('hub_platform_billing_payments')
    .select('mp_preapproval_id, commercial_effects_status')
    .in('commercial_effects_status', [
      'period_pending',
      'period_applied',
      'activation_pending',
    ])
    .limit(limit);
  for (const row of incomplete || []) {
    if (row.mp_preapproval_id) await enqueueUnique(String(row.mp_preapproval_id));
  }

  await recordPlatformBillingEvent({
    eventType: 'reconcile_sweep_completed',
    actorType,
    details: { recoveredLeases, reconciled, quarantined, errors: errors.slice(0, 20) },
  });

  return { recoveredLeases, reconciled, quarantined, errors };
}

export async function pollPlatformBillingInbox(limit = 10, leaseOwner = 'poller') {
  await recoverStaleBillingInboxLeases();
  const { data: rows, error } = await supabaseAdmin
    .from('hub_platform_billing_webhook_inbox')
    .select('id')
    .in('status', ['received', 'failed'])
    .lte('next_attempt_at', new Date().toISOString())
    .order('next_attempt_at', { ascending: true })
    .limit(limit);
  if (error) {
    if (String(error.message || '').includes('hub_platform_billing_webhook_inbox')) {
      return [{ ok: false, reason: 'migration_208_missing' }];
    }
    throw error;
  }
  const results = [];
  for (const row of rows || []) {
    results.push(await processPlatformBillingInboxItem(String(row.id), leaseOwner));
  }
  return results;
}

async function claimInboxItemAtomic(
  inboxId: string,
  leaseOwner: string,
): Promise<{ claimed: boolean; attempts: number; maxAttempts: number; row: Record<string, unknown> | null }> {
  const { data, error } = await supabaseAdmin.rpc('hub_platform_claim_billing_inbox_item', {
    p_inbox_id: inboxId,
    p_lease_owner: leaseOwner,
    p_lease_seconds: 60,
  });
  if (!error && data) {
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>;
    return {
      claimed: true,
      attempts: Number(row.attempts || 1),
      maxAttempts: Number(row.max_attempts || 8),
      row,
    };
  }

  // Fallback atômico: CAS com status + lease expirado (não degrada concorrência).
  const { data: before } = await supabaseAdmin
    .from('hub_platform_billing_webhook_inbox')
    .select('*')
    .eq('id', inboxId)
    .maybeSingle();
  if (!before) {
    return { claimed: false, attempts: 0, maxAttempts: 8, row: null };
  }
  const status = String(before.status || '');
  const leaseExpired =
    before.leased_until == null || new Date(String(before.leased_until)).getTime() < Date.now();
  const claimable =
    leaseExpired &&
    (['received', 'failed'].includes(status) || status === 'processing');
  if (!claimable) {
    return { claimed: false, attempts: 0, maxAttempts: Number(before.max_attempts || 8), row: null };
  }
  const attempts = Number(before.attempts || 0) + 1;
  const nextGen = Number(before.lease_generation || 0) + 1;
  let q = supabaseAdmin
    .from('hub_platform_billing_webhook_inbox')
    .update({
      status: 'processing',
      attempts,
      leased_until: new Date(Date.now() + 60_000).toISOString(),
      lease_owner: leaseOwner,
      lease_generation: nextGen,
      updated_at: new Date().toISOString(),
    })
    .eq('id', inboxId)
    .eq('status', status);
  if (before.leased_until) {
    q = q.eq('leased_until', before.leased_until);
  } else {
    q = q.is('leased_until', null);
  }
  const { data: updated, error: updErr } = await q.select('*').maybeSingle();
  if (updErr || !updated) {
    return { claimed: false, attempts, maxAttempts: Number(before.max_attempts || 8), row: null };
  }
  return {
    claimed: true,
    attempts,
    maxAttempts: Number(updated.max_attempts || 8),
    row: updated as Record<string, unknown>,
  };
}

export async function processPlatformBillingInboxItem(
  inboxId: string,
  leaseOwner = 'worker',
): Promise<{ ok: boolean; reason?: string; activated?: boolean }> {
  const claim = await claimInboxItemAtomic(inboxId, leaseOwner);
  if (!claim.claimed || !claim.row) {
    return { ok: false, reason: 'not_claimable' };
  }

  const row = claim.row;
  const attempts = claim.attempts;
  const maxAttempts = claim.maxAttempts;
  const leaseGeneration = Number(row.lease_generation || 0);
  const claimedOwner = String(row.lease_owner || leaseOwner);

  try {
    const topic = String(row.topic || '').toLowerCase();
    const dataId = String(row.data_id || '').trim();
    if (!dataId) {
      await quarantineInbox(inboxId, 'data_id ausente');
      return { ok: false, reason: 'quarantine_no_data_id' };
    }

    const correlationId = `inbox:${inboxId}`;
    const isPayment =
      topic.includes('authorized_payment') || topic.includes('subscription_authorized_payment');
    const isSubscription =
      !isPayment &&
      (!topic || topic.includes('preapproval') || topic.includes('subscription'));

    let activated = false;
    if (isSubscription) {
      const result = await reconcilePreapprovalWithPayments({
        preapprovalId: dataId,
        inboxId,
        actorType: 'webhook',
        correlationId,
        leaseFence: { inboxId, owner: claimedOwner, generation: leaseGeneration },
      });
      activated = result.activated;
    } else if (isPayment) {
      const authPay = await fetchMercadoPagoAuthorizedPayment(dataId);
      const preapprovalId = String(authPay.preapproval_id || '');
      if (!preapprovalId) {
        await quarantineInbox(inboxId, 'authorized_payment sem preapproval_id');
        return { ok: false, reason: 'quarantine' };
      }
      const result = await reconcilePreapprovalWithPayments({
        preapprovalId,
        inboxId,
        actorType: 'webhook',
        correlationId,
        leaseFence: { inboxId, owner: claimedOwner, generation: leaseGeneration },
      });
      activated = result.activated;
      if (result.clinicId) {
        const sub = await getClinicSubscription(result.clinicId);
        await upsertAndApplyBillingPayment({
          clinicId: result.clinicId,
          subscriptionId: sub?.id ?? null,
          mpPreapprovalId: preapprovalId,
          authPay,
          correlationId,
          actorType: 'webhook',
          leaseFence: { inboxId, owner: claimedOwner, generation: leaseGeneration },
        });
      }
    } else {
      await reconcilePreapprovalWithPayments({
        preapprovalId: dataId,
        inboxId,
        actorType: 'webhook',
        correlationId,
        leaseFence: { inboxId, owner: claimedOwner, generation: leaseGeneration },
      });
    }

    // Fence: worker com lease expirado/roubado não grava processed.
    const { data: finished, error: finErr } = await supabaseAdmin
      .from('hub_platform_billing_webhook_inbox')
      .update({
        status: 'processed',
        processed_at: new Date().toISOString(),
        last_error: null,
        leased_until: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', inboxId)
      .eq('lease_owner', claimedOwner)
      .eq('lease_generation', leaseGeneration)
      .eq('status', 'processing')
      .select('id')
      .maybeSingle();
    if (finErr) throw finErr;
    if (!finished) {
      return { ok: false, reason: 'lease_lost_after_work' };
    }

    return { ok: true, activated };
  } catch (e) {
    const msg = (e as Error).message || 'process_failed';
    if ((e as { quarantine?: boolean }).quarantine) {
      await quarantineInbox(inboxId, msg);
      return { ok: false, reason: 'quarantine' };
    }
    // Só falha se ainda formos o dono do lease.
    await supabaseAdmin
      .from('hub_platform_billing_webhook_inbox')
      .update({
        status: attempts >= maxAttempts ? 'dead' : 'failed',
        last_error: msg.slice(0, 2000),
        next_attempt_at: new Date(
          Date.now() + backoffSeconds(attempts) * 1000,
        ).toISOString(),
        leased_until: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', inboxId)
      .eq('lease_owner', claimedOwner)
      .eq('lease_generation', leaseGeneration);
    return { ok: false, reason: msg };
  }
}
