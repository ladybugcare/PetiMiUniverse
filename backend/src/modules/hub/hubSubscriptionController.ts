import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase.js';
import { asyncHandler } from '../../middleware/errorHandler.js';
import { ExternalServiceError, ForbiddenError, ValidationError } from '../../utils/errors.js';
import {
  canStartClinicTrial,
  cancelClinicSubscription,
  chargeAmountCentsForSubscription,
  getClinicSubscription,
  HubPlanError,
  isBillingHomologClinic,
  listPublicPlansAndModules,
  startClinicTrial,
  toSessionSubscriptionPayloadAsync,
} from './hubSubscriptionService.js';
import {
  HubCheckoutBlockedError,
  HubCheckoutConflictError,
  runPlatformCheckout,
} from './hubPlatformCheckout.js';
import { SOLO_PRIMARY_MODULE_OPTIONS, VET_SOLO_PLAN_SLUG } from './hubPlanDefaults.js';
import {
  acceptCommercialProposal,
  healCanceledSubscriptionWithAcceptedProposal,
  listCommercialProposalsForClinic,
  listProposalsByLifecycle,
} from './hubCommercialProposals.js';
import {
  humanizeMercadoPagoCheckoutError,
  isValidMercadoPagoSignature,
  mercadoPagoConfigured,
  resolveCheckoutPayerEmail,
} from './hubMercadoPago.js';
import { enqueuePlatformBillingInbox } from './hubPlatformBillingInbox.js';
import {
  pollPlatformBillingInbox,
  processPlatformBillingInboxItem,
  reconcilePreapprovalWithPayments,
  runPlatformBillingReconcileSweep,
} from './hubPlatformBillingProcessor.js';

function hubWebBase(): string {
  const raw = process.env.HUB_WEB_URL?.trim() || process.env.FRONTEND_URL?.trim();
  if (!raw) throw new ValidationError('HUB_WEB_URL não configurada no servidor');
  return raw.replace(/\/$/, '');
}

async function clinicForUser(userId: string): Promise<{ clinicId: string; role: string } | null> {
  const { data, error } = await supabaseAdmin
    .from('clinic_users')
    .select('clinic_id, role, status, created_at')
    .eq('user_id', userId)
    .not('clinic_id', 'is', null)
    .order('created_at', { ascending: true });
  if (error) throw error;
  const rows = (data || []) as Array<{ clinic_id: string; role: string; status: string }>;
  const row = rows.find((r) => r.status === 'active') || rows[0];
  if (!row?.clinic_id) return null;
  return { clinicId: row.clinic_id, role: String(row.role || '').toUpperCase() };
}

/** GET /api/hub/subscription/plans — catálogo (beta e/ou planos pagos do lançamento). */
export const getHubSubscriptionPlans = asyncHandler(async (_req: Request, res: Response) => {
  const catalog = await listPublicPlansAndModules();
  res.json({ ...catalog, mercado_pago_configured: mercadoPagoConfigured() });
});

function isCommercialManager(clinicRole: string): boolean {
  return clinicRole === 'CADMIN';
}

/** Payload operacional (colaboradores): entitlements + access_mode, sem contrato/preço/MP. */
function operationalSubscriptionView(
  sessionSub: NonNullable<Awaited<ReturnType<typeof toSessionSubscriptionPayloadAsync>>>,
) {
  return {
    status: sessionSub.status,
    is_beta: sessionSub.is_beta,
    base_plan_slug: sessionSub.base_plan_slug,
    enabled_modules: sessionSub.enabled_modules,
    disabled_operational_areas: sessionSub.disabled_operational_areas,
    access_mode: sessionSub.access_mode,
    commercial_restriction: sessionSub.commercial_restriction ?? null,
    notice_code: sessionSub.notice_code ?? null,
    max_units: sessionSub.max_units,
    max_users: sessionSub.max_users,
    usage: sessionSub.usage,
    limits_exceeded: sessionSub.limits_exceeded,
    plan_config: sessionSub.plan_config,
  };
}

/** Payload comercial (CADMIN): contrato + preços; sem mp_preapproval_id no frontend. */
function commercialSubscriptionView(
  sessionSub: NonNullable<Awaited<ReturnType<typeof toSessionSubscriptionPayloadAsync>>>,
  sub: Awaited<ReturnType<typeof getClinicSubscription>>,
) {
  const catalogCents = sub?.hub_platform_plans?.monthly_price_cents ?? null;
  const overrideCents = sub?.override_monthly_cents ?? null;
  const negotiatedSlug =
    typeof sub?.access_grant_conditions?.negotiated_plan_slug === 'string'
      ? String(sub.access_grant_conditions.negotiated_plan_slug).trim() || null
      : null;
  const planSlugForCharge = negotiatedSlug || sessionSub.base_plan_slug;
  // Override da proposta só vale no plano negociado (mesma regra do checkout).
  const chargeable =
    sub && planSlugForCharge && catalogCents != null
      ? chargeAmountCentsForSubscription(planSlugForCharge, catalogCents, sub)
      : overrideCents != null && overrideCents >= 0
        ? overrideCents
        : catalogCents;
  const conditions = (sub?.access_grant_conditions || {}) as Record<string, unknown>;
  const renewalDisabled = Boolean(
    conditions.renewal_disabled || conditions.cancel_at_period_end || sub?.status === 'canceled',
  );
  const cancelRequestedAt =
    typeof conditions.cancel_requested_at === 'string' ? conditions.cancel_requested_at : null;
  return {
    ...sessionSub,
    plan_name: sub?.hub_platform_plans?.name ?? null,
    monthly_price_cents: catalogCents,
    override_monthly_cents: overrideCents,
    chargeable_monthly_cents: chargeable,
    negotiated_plan_slug: negotiatedSlug || sessionSub.base_plan_slug,
    current_period_end: sub?.current_period_end ?? null,
    access_grant_expires_at: sub?.access_grant_expires_at ?? null,
    access_grant_origin: sessionSub.access_grant_origin ?? null,
    canceled_at: sub?.canceled_at ?? null,
    cancel_requested_at: cancelRequestedAt,
    renewal_disabled: renewalDisabled,
    access_ends_at:
      sub?.status === 'canceled' ? sub?.current_period_end ?? null : null,
    can_manage_billing: true,
    // Referências MP internas não vão ao frontend; sync/checkout usam servidor.
    has_mercadopago_link: Boolean(sub?.mp_preapproval_id),
  };
}

/** GET /api/hub/subscription — assinatura da clínica logada. */
export const getHubSubscriptionMe = asyncHandler(async (req: Request, res: Response) => {
  const clinic = await clinicForUser(req.user!.id);
  if (!clinic) throw new ValidationError('Nenhuma clínica vinculada a esta conta.');
  const sub = await healCanceledSubscriptionWithAcceptedProposal(clinic.clinicId);
  const catalog = await listPublicPlansAndModules();
  const sessionSub = await toSessionSubscriptionPayloadAsync(sub);
  const canManage = isCommercialManager(clinic.role);

  const homolog = isBillingHomologClinic(clinic.clinicId);
  res.json({
    mercado_pago_configured: canManage ? mercadoPagoConfigured() : false,
    can_checkout: canManage,
    can_sync: canManage,
    can_manage_billing: canManage,
    can_start_trial: canManage ? canStartClinicTrial(sub, clinic.clinicId) : false,
    /** Homologação restrita: libera trial/checkout no FE sem flags globais. */
    billing_homolog: canManage ? homolog : false,
    mode: catalog.mode,
    paid_plans: canManage ? catalog.paid_plans : [],
    subscription: sessionSub
      ? canManage
        ? commercialSubscriptionView(sessionSub, sub)
        : operationalSubscriptionView(sessionSub)
      : null,
  });
});

/** Strict: rejeita mass-assignment de campos administrativos (preço, módulos, mp ids, etc.). */
const checkoutBody = z
  .object({
    plan_slug: z.string().trim().min(2).max(50),
    idempotency_key: z.string().trim().min(8).max(128).optional(),
    primary_module: z.enum(SOLO_PRIMARY_MODULE_OPTIONS).optional(),
    /** Obrigatório na contratação antecipada durante trial. */
    financial_authorization: z.boolean().optional(),
    /**
     * E-mail do pagador no Mercado Pago (pode diferir do login Hub).
     * Persistido só no checkout intent — não altera o cadastro do usuário.
     */
    payer_email: z.string().trim().email('Informe um e-mail válido para pagamento.').max(254).optional(),
  })
  .strict();

/** POST /api/hub/subscription/checkout — intent Hub-first + preapproval MP (Fase 1A). */
export const postHubSubscriptionCheckout = asyncHandler(async (req: Request, res: Response) => {
  const parsed = checkoutBody.safeParse(req.body);
  if (!parsed.success) {
    const payerIssue = parsed.error.issues.find((i) => i.path[0] === 'payer_email');
    if (payerIssue) throw new ValidationError(payerIssue.message || 'Informe um e-mail válido para pagamento.');
    throw new ValidationError('Informe o plano.');
  }

  const clinic = await clinicForUser(req.user!.id);
  if (!clinic) throw new ValidationError('Nenhuma clínica vinculada a esta conta.');
  if (clinic.role !== 'CADMIN') {
    throw new ForbiddenError('Só o administrador da clínica pode assinar o plano.');
  }

  const email = req.user!.email?.trim();
  if (!email && !parsed.data.payer_email) {
    throw new ValidationError('Informe o e-mail para pagamento no Mercado Pago.');
  }

  if (parsed.data.plan_slug === VET_SOLO_PLAN_SLUG && !parsed.data.primary_module) {
    throw new ValidationError(
      'O plano Solo exige a escolha de um módulo incluso (Clínica, Banho e Tosa, Hotel & Creche ou Leva e Traz).',
    );
  }

  const headerKey = String(req.header('idempotency-key') || req.header('x-idempotency-key') || '').trim();
  const idempotencyKey =
    parsed.data.idempotency_key || headerKey || `hub_checkout_${randomUUID().replace(/-/g, '')}`;

  // Sem query: o MP anexa `?preapproval_id=…`. Com `?retorno=1` vira `?retorno=1?preapproval_id=` e o FE não sincroniza.
  const backUrl = `${hubWebBase()}/hub/assinatura`;
  const payerEmail = resolveCheckoutPayerEmail({
    accountEmail: email || '',
    requestedPayerEmail: parsed.data.payer_email,
    isHomologClinic: isBillingHomologClinic(clinic.clinicId),
  });
  if (!payerEmail) {
    throw new ValidationError('Informe o e-mail para pagamento no Mercado Pago.');
  }

  try {
    const result = await runPlatformCheckout({
      clinicId: clinic.clinicId,
      userId: req.user!.id,
      payerEmail,
      planSlug: parsed.data.plan_slug,
      idempotencyKey,
      backUrl,
      primaryModule: parsed.data.primary_module,
      financialAuthorization: parsed.data.financial_authorization === true,
    });
    res.json({
      init_point: result.init_point,
      preapproval_id: result.preapproval_id,
      checkout_intent_id: result.checkout_intent_id,
      reused: result.reused,
      external_reference: result.external_reference,
    });
  } catch (e) {
    if (e instanceof HubPlanError) throw new ValidationError(e.message);
    if (e instanceof HubCheckoutConflictError) {
      res.status(409).json({ error: e.message, code: e.code });
      return;
    }
    if (e instanceof HubCheckoutBlockedError) {
      res.status(409).json({ error: e.message, code: e.code });
      return;
    }
    throw new ExternalServiceError(
      humanizeMercadoPagoCheckoutError((e as Error).message || 'Falha ao abrir o Mercado Pago'),
      'mercadopago',
    );
  }
});

/** POST /api/hub/subscription/start-trial — CADMIN; 30 dias Essencial-equivalente sem cartão. */
export const postHubSubscriptionStartTrial = asyncHandler(async (req: Request, res: Response) => {
  const clinic = await clinicForUser(req.user!.id);
  if (!clinic) throw new ValidationError('Nenhuma clínica vinculada a esta conta.');
  if (!isCommercialManager(clinic.role)) {
    throw new ForbiddenError('Só o administrador da clínica pode iniciar o trial.');
  }
  try {
    const sub = await startClinicTrial({
      clinicId: clinic.clinicId,
      actorUserId: req.user!.id,
    });
    const sessionSub = await toSessionSubscriptionPayloadAsync(sub);
    res.status(201).json({
      subscription: sessionSub ? commercialSubscriptionView(sessionSub, sub) : null,
    });
  } catch (e) {
    if (e instanceof HubPlanError) throw new ValidationError(e.message);
    throw e;
  }
});

const cancelBody = z
  .object({
    reason: z.string().trim().max(2000).optional(),
  })
  .strict();

/** POST /api/hub/subscription/cancel — CADMIN; acesso até fim do período pago. */
export const postHubSubscriptionCancel = asyncHandler(async (req: Request, res: Response) => {
  const parsed = cancelBody.safeParse(req.body ?? {});
  if (!parsed.success) throw new ValidationError('Payload inválido.');
  const clinic = await clinicForUser(req.user!.id);
  if (!clinic) throw new ValidationError('Nenhuma clínica vinculada a esta conta.');
  if (!isCommercialManager(clinic.role)) {
    throw new ForbiddenError('Só o administrador da clínica pode cancelar a assinatura.');
  }
  try {
    const sub = await cancelClinicSubscription({
      clinicId: clinic.clinicId,
      actorUserId: req.user!.id,
      reason: parsed.data.reason,
    });
    const sessionSub = await toSessionSubscriptionPayloadAsync(sub);
    res.json({
      subscription: sessionSub ? commercialSubscriptionView(sessionSub, sub) : null,
    });
  } catch (e) {
    if (e instanceof HubPlanError) throw new ValidationError(e.message);
    throw e;
  }
});

/** GET /api/hub/subscription/proposals — disponíveis / aplicadas / histórico (CADMIN). */
export const getHubSubscriptionProposals = asyncHandler(async (req: Request, res: Response) => {
  const clinic = await clinicForUser(req.user!.id);
  if (!clinic) throw new ValidationError('Nenhuma clínica vinculada a esta conta.');
  if (!isCommercialManager(clinic.role)) {
    throw new ForbiddenError('Só o administrador da clínica pode ver propostas comerciais.');
  }
  const sub = await getClinicSubscription(clinic.clinicId);
  const proposals = await listCommercialProposalsForClinic(clinic.clinicId);
  const buckets = listProposalsByLifecycle(proposals, sub);
  const serialize = (p: (typeof buckets.all)[number]) => ({
    id: p.id,
    version: p.version,
    status: p.status,
    lifecycle: p.lifecycle,
    title: p.title,
    notes: p.notes,
    expires_at: p.expires_at,
    accepted_at: p.accepted_at,
    resulting_snapshot_id: p.resulting_snapshot_id,
    items: p.items,
  });
  res.json({
    has_proposals: buckets.all.length > 0,
    available: buckets.available.map(serialize),
    applied: buckets.applied.map(serialize),
    history: buckets.history.map(serialize),
    /** Lista plana com lifecycle — compatível com clientes que leem `proposals`. */
    proposals: buckets.all.map(serialize),
  });
});

const acceptProposalBody = z
  .object({
    financial_authorization: z.literal(true),
  })
  .strict();

/** POST /api/hub/subscription/proposals/:id/accept — contratação efetiva pelo valor negociado. */
export const postHubSubscriptionProposalAccept = asyncHandler(async (req: Request, res: Response) => {
  const parsed = acceptProposalBody.safeParse(req.body);
  if (!parsed.success) {
    throw new ValidationError(
      'Aceite exige financial_authorization=true (autorização financeira explícita).',
    );
  }
  const clinic = await clinicForUser(req.user!.id);
  if (!clinic) throw new ValidationError('Nenhuma clínica vinculada a esta conta.');
  if (!isCommercialManager(clinic.role)) {
    throw new ForbiddenError('Só o administrador da clínica pode aceitar propostas.');
  }
  const proposalId = String(req.params.id || '').trim();
  if (!proposalId) throw new ValidationError('proposal id é obrigatório');
  try {
    const result = await acceptCommercialProposal({
      proposalId,
      clinicId: clinic.clinicId,
      actorUserId: req.user!.id,
      financialAuthorization: true,
    });
    const sub = await getClinicSubscription(clinic.clinicId);
    const sessionSub = await toSessionSubscriptionPayloadAsync(sub);
    res.json({
      proposal: result.proposal,
      subscription: sessionSub ? commercialSubscriptionView(sessionSub, sub) : null,
    });
  } catch (e) {
    if (e instanceof HubPlanError) throw new ValidationError(e.message);
    throw e;
  }
});

/** GET /api/hub/subscription/payments — histórico de cobranças (CADMIN). */
export const getHubSubscriptionPayments = asyncHandler(async (req: Request, res: Response) => {
  const clinic = await clinicForUser(req.user!.id);
  if (!clinic) throw new ValidationError('Nenhuma clínica vinculada a esta conta.');
  if (!isCommercialManager(clinic.role)) {
    throw new ForbiddenError('Só o administrador da clínica pode ver o histórico de cobranças.');
  }
  const { data, error } = await supabaseAdmin
    .from('hub_platform_billing_payments')
    .select(
      'id, amount_cents, currency, status, payment_outcome, billing_period_key, period_applied, created_at, mp_payment_id, mp_authorized_payment_id',
    )
    .eq('clinic_id', clinic.clinicId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) {
    if (String(error.message || '').includes('hub_platform_billing_payments')) {
      res.json({ payments: [] });
      return;
    }
    throw error;
  }
  res.json({
    payments: (data || []).map((row) => ({
      id: row.id,
      amount_cents: row.amount_cents,
      currency: row.currency || 'BRL',
      status: row.status,
      payment_outcome: row.payment_outcome ?? null,
      billing_period_key: row.billing_period_key ?? null,
      period_applied: Boolean(row.period_applied),
      created_at: row.created_at,
      // IDs MP só para suporte CADMIN — sem tokens.
      has_mp_payment: Boolean(row.mp_payment_id || row.mp_authorized_payment_id),
    })),
  });
});

/** POST /api/hub/subscription/sync — somente CADMIN; conciliação automática (cron/webhook) permanece independente. */
export const postHubSubscriptionSync = asyncHandler(async (req: Request, res: Response) => {
  const clinic = await clinicForUser(req.user!.id);
  if (!clinic) throw new ValidationError('Nenhuma clínica vinculada a esta conta.');
  if (!isCommercialManager(clinic.role)) {
    throw new ForbiddenError('Somente o administrador da clínica pode sincronizar a assinatura.');
  }

  const sub = await getClinicSubscription(clinic.clinicId);
  const sessionBefore = await toSessionSubscriptionPayloadAsync(sub);
  if (!sub?.mp_preapproval_id) {
    res.json({
      subscription: sessionBefore ? commercialSubscriptionView(sessionBefore, sub) : null,
      synced: false,
    });
    return;
  }
  if (!mercadoPagoConfigured()) {
    res.json({
      subscription: sessionBefore ? commercialSubscriptionView(sessionBefore, sub) : null,
      synced: false,
      notice_code: 'mp_communication_temporary',
    });
    return;
  }

  try {
    await enqueuePlatformBillingInbox({
      source: 'sync',
      topic: 'subscription_preapproval',
      dataId: sub.mp_preapproval_id,
      payload: { preapproval_id: sub.mp_preapproval_id, clinic_id: clinic.clinicId },
      clinicId: clinic.clinicId,
    });
    await reconcilePreapprovalWithPayments({ preapprovalId: sub.mp_preapproval_id });
  } catch (e) {
    console.warn('[hubSubscription] sync', (e as Error).message);
    const freshErr = await getClinicSubscription(clinic.clinicId);
    const sessionErr = await toSessionSubscriptionPayloadAsync(freshErr);
    res.json({
      subscription: sessionErr ? commercialSubscriptionView(sessionErr, freshErr) : null,
      synced: false,
      notice_code: 'mp_communication_temporary',
    });
    return;
  }

  const fresh = await getClinicSubscription(clinic.clinicId);
  const sessionFresh = await toSessionSubscriptionPayloadAsync(fresh);
  res.json({
    subscription: sessionFresh ? commercialSubscriptionView(sessionFresh, fresh) : null,
    synced: true,
  });
});

function webhookDataId(req: Request): string | null {
  const query = req.query as Record<string, unknown>;
  const fromQuery = query['data.id'] ?? query.id;
  if (typeof fromQuery === 'string' && fromQuery.trim()) return fromQuery.trim();
  const body = req.body as { data?: { id?: string }; id?: string } | undefined;
  const fromBody = body?.data?.id || body?.id;
  return fromBody ? String(fromBody) : null;
}

function webhookTopic(req: Request): string {
  const query = req.query as Record<string, unknown>;
  const topic = query.topic ?? query.type;
  const body = req.body as { type?: string; topic?: string } | undefined;
  return String(topic || body?.type || body?.topic || '').toLowerCase();
}

/** POST /api/public/mercadopago/webhook — HMAC obrigatório; inbox antes do ACK (Fase 1B). */
export const postMercadoPagoWebhook = asyncHandler(async (req: Request, res: Response) => {
  const dataId = webhookDataId(req);
  const topic = webhookTopic(req);
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim();
  const requestId = req.header('x-request-id') || undefined;

  // Fail-closed: sem secret não aceita (staging/prod).
  if (!secret) {
    res.status(503).json({ error: 'Webhook Mercado Pago não configurado (secret ausente)' });
    return;
  }

  const ok = isValidMercadoPagoSignature({
    signatureHeader: req.header('x-signature') || undefined,
    requestId,
    dataId: dataId || undefined,
    secret,
  });
  if (!ok) {
    res.status(401).json({ error: 'Assinatura do webhook inválida' });
    return;
  }

  if (!dataId || !mercadoPagoConfigured()) {
    res.status(200).json({ ok: true, ignored: true });
    return;
  }

  try {
    // Persistência durável ANTES do ACK — não processar de forma síncrona crítica.
    await enqueuePlatformBillingInbox({
      source: 'webhook',
      topic,
      dataId,
      requestId: requestId || null,
      payload: {
        query: req.query,
        body: req.body,
        topic,
        data_id: dataId,
      },
    });
  } catch (e) {
    console.error('[mercadopago] webhook enqueue', (e as Error).message);
    res.status(500).json({ error: 'Falha ao enfileirar aviso' });
    return;
  }

  res.status(200).json({ ok: true });
});

/** Exposto para testes da Fase 1C. */
export function assertCronSecretHeader(
  cronSecretEnv: string | undefined,
  headerValue: string | undefined,
): boolean {
  const secret = cronSecretEnv?.trim();
  const hdr = String(headerValue || '').trim();
  return Boolean(secret && hdr && hdr === secret);
}

export function isPlatformAdminRole(role: string | undefined | null): boolean {
  return String(role || '').toLowerCase() === 'admin';
}

export function canReprocessPlatformBillingInbox(input: {
  role?: string | null;
  cronSecretEnv?: string;
  cronHeader?: string;
}): boolean {
  if (assertCronSecretHeader(input.cronSecretEnv, input.cronHeader)) return true;
  return isPlatformAdminRole(input.role);
}

function assertCronSecret(req: Request, res: Response): boolean {
  if (!assertCronSecretHeader(process.env.CRON_SECRET, String(req.headers['x-cron-secret'] || ''))) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

/** POST /api/hub/subscription/billing-inbox/poll — somente serviço interno (CRON_SECRET). */
export const postHubBillingInboxPoll = asyncHandler(async (req: Request, res: Response) => {
  if (!assertCronSecret(req, res)) return;
  const results = await pollPlatformBillingInbox(20, 'cron');
  res.json({ results });
});

/**
 * POST /api/hub/subscription/billing-reconcile
 * Conciliação INDEPENDENTE da inbox (CRON_SECRET). Não substitui webhooks; cobre eventos ausentes.
 */
export const postHubBillingReconcile = asyncHandler(async (req: Request, res: Response) => {
  if (!assertCronSecret(req, res)) return;
  if (!mercadoPagoConfigured()) {
    res.status(503).json({ error: 'Mercado Pago não configurado' });
    return;
  }
  const summary = await runPlatformBillingReconcileSweep({
    limit: Number(req.body?.limit || 40),
    actorType: 'cron',
  });
  res.json({ summary });
});

/**
 * POST /api/hub/subscription/billing-inbox/:id/reprocess
 * Somente admin da plataforma PetMi OU CRON_SECRET. CADMIN/colaborador: 403.
 * Reprocessar não contorna idempotência de vigência/pagamento (1A/1B).
 */
export const postHubBillingInboxReprocess = asyncHandler(async (req: Request, res: Response) => {
  const cronOk = assertCronSecretHeader(
    process.env.CRON_SECRET,
    String(req.headers['x-cron-secret'] || ''),
  );
  if (
    !canReprocessPlatformBillingInbox({
      role: req.user?.role,
      cronSecretEnv: process.env.CRON_SECRET,
      cronHeader: String(req.headers['x-cron-secret'] || ''),
    })
  ) {
    res.status(403).json({
      error: 'Acesso negado. Reprocessamento financeiro exige admin da plataforma ou CRON_SECRET.',
    });
    return;
  }
  const result = await processPlatformBillingInboxItem(
    String(req.params.id),
    cronOk ? 'cron-reprocess' : `admin:${req.user?.id || 'unknown'}`,
  );
  res.json({ result });
});
