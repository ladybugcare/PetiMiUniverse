import type { Request, Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../middleware/errorHandler.js';
import { ValidationError } from '../../utils/errors.js';
import { createAuditLog, extractRequestMetadata } from '../../utils/auditLog.js';
import {
  ALL_HUB_MODULES,
  getClinicSubscription,
  patchClinicSubscription,
  createBetaSubscription,
  extendClinicTrial,
  grantAdminCommercialAccess,
  HubPlanError,
} from '../../modules/hub/hubSubscriptionService.js';
import {
  createCommercialProposal,
  listCommercialProposalsForClinic,
} from '../../modules/hub/hubCommercialProposals.js';
import { isFounderProgramMember } from '../../modules/hub/hubFounderProgram.js';

const MODULE_SET = new Set<string>(ALL_HUB_MODULES);

/**
 * Strict: status=active removido — cortesia/Fundador via POST .../access-grant.
 * Não aceita mp_preapproval_id / current_period_end / clinic_id no body.
 */
const patchBodySchema = z
  .object({
    is_beta: z.boolean().optional(),
    /** Participação legada no Programa Fundadores (independente de gratuidade/beta). */
    founder_program_member: z.boolean().optional(),
    beta_free_until: z.union([z.string(), z.null()]).optional(),
    beta_discount_percent: z.number().int().min(0).max(100).nullable().optional(),
    override_monthly_cents: z.number().int().min(0).nullable().optional(),
    beta_notes: z.string().max(2000).nullable().optional(),
    enabled_modules: z.array(z.string()).optional(),
    status: z
      .enum(['beta', 'trialing', 'past_due', 'canceled', 'pending_payment', 'suspended'])
      .optional(),
  })
  .strict();

const grantBodySchema = z
  .object({
    origin: z.enum(['admin_courtesy', 'special_contract', 'founder_beta', 'trial']),
    reason: z.string().trim().min(3).max(2000),
    expires_at: z.union([z.string(), z.null()]).optional(),
    conditions: z.record(z.string(), z.unknown()).optional(),
    enabled_modules: z.array(z.string()).optional(),
  })
  .strict();

function requirePlatformAdmin(req: Request, res: Response): boolean {
  const role = String(req.user?.role || '').toLowerCase();
  if (role !== 'admin') {
    res.status(403).json({ error: 'Acesso negado' });
    return false;
  }
  return true;
}

function serializeSubscription(sub: Awaited<ReturnType<typeof getClinicSubscription>>) {
  if (!sub) return null;
  return {
    id: sub.id,
    clinic_id: sub.clinic_id,
    status: sub.status,
    is_beta: sub.is_beta,
    founder_program_member: isFounderProgramMember(sub),
    beta_free_until: sub.beta_free_until,
    beta_discount_percent: sub.beta_discount_percent,
    override_monthly_cents: sub.override_monthly_cents,
    beta_notes: sub.beta_notes,
    enabled_modules: sub.enabled_modules,
    started_at: sub.started_at,
    canceled_at: sub.canceled_at,
    access_grant_origin: sub.access_grant_origin ?? null,
    access_grant_reason: sub.access_grant_reason ?? null,
    access_grant_expires_at: sub.access_grant_expires_at ?? null,
    access_grant_granted_at: sub.access_grant_granted_at ?? null,
    access_grant_conditions: sub.access_grant_conditions ?? null,
    current_period_end: sub.current_period_end ?? null,
    mp_preapproval_id: sub.mp_preapproval_id ?? null,
    base_plan: sub.hub_platform_plans
      ? {
          slug: sub.hub_platform_plans.slug,
          name: sub.hub_platform_plans.name,
          max_units: sub.hub_platform_plans.max_units,
          max_users: sub.hub_platform_plans.max_users,
          plan_config: sub.hub_platform_plans.plan_config ?? null,
        }
      : null,
    founder_billing_note:
      'Cortesia/Fundador: use POST access-grant (não status=active). override_monthly_cents = preço especial no checkout. Sem receita fictícia.',
  };
}

/** GET /admin/clinics/:clinicId/subscription */
export const getAdminClinicSubscription = asyncHandler(async (req: Request, res: Response) => {
  if (!requirePlatformAdmin(req, res)) return;

  const clinicId = String(req.params.clinicId || '').trim();
  if (!clinicId) {
    throw new ValidationError('clinicId é obrigatório');
  }

  let sub = await getClinicSubscription(clinicId);
  if (!sub) {
    sub = await createBetaSubscription(clinicId, { notes: 'Criada sob demanda pelo admin' });
  }

  res.json({
    subscription: serializeSubscription(sub),
    available_modules: [...ALL_HUB_MODULES],
  });
});

/** PATCH /admin/clinics/:clinicId/subscription */
export const patchAdminClinicSubscription = asyncHandler(async (req: Request, res: Response) => {
  if (!requirePlatformAdmin(req, res)) return;

  const clinicId = String(req.params.clinicId || '').trim();
  if (!clinicId) {
    throw new ValidationError('clinicId é obrigatório');
  }

  const parsed = patchBodySchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
  }

  const body = parsed.data;
  if (body.enabled_modules) {
    const invalid = body.enabled_modules.filter((m) => !MODULE_SET.has(m));
    if (invalid.length) {
      throw new ValidationError(`Módulos inválidos: ${invalid.join(', ')}`);
    }
  }

  let betaFreeUntil: string | null | undefined = body.beta_free_until;
  if (betaFreeUntil === '') betaFreeUntil = null;
  if (typeof betaFreeUntil === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(betaFreeUntil)) {
    betaFreeUntil = `${betaFreeUntil}T23:59:59.999Z`;
  }

  try {
    const sub = await patchClinicSubscription(clinicId, {
      ...body,
      beta_free_until: betaFreeUntil,
    });

    const metadata = extractRequestMetadata(req);
    await createAuditLog({
      user_id: req.user!.id,
      clinic_id: clinicId,
      action: 'ADMIN_PATCH_HUB_SUBSCRIPTION',
      entity_type: 'clinic_hub_subscriptions',
      entity_id: sub.id,
      new_values: body,
      ...metadata,
    });

    res.json({
      subscription: serializeSubscription(sub),
      available_modules: [...ALL_HUB_MODULES],
    });
  } catch (e) {
    if (e instanceof HubPlanError) throw new ValidationError(e.message);
    throw e;
  }
});

/**
 * POST /admin/clinics/:clinicId/subscription/access-grant
 * Concede acesso sem pagamento (cortesia / especial / Fundador / trial).
 */
export const postAdminClinicAccessGrant = asyncHandler(async (req: Request, res: Response) => {
  if (!requirePlatformAdmin(req, res)) return;

  const clinicId = String(req.params.clinicId || '').trim();
  if (!clinicId) throw new ValidationError('clinicId é obrigatório');

  const parsed = grantBodySchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
  }

  const body = parsed.data;
  if (body.enabled_modules) {
    const invalid = body.enabled_modules.filter((m) => !MODULE_SET.has(m));
    if (invalid.length) {
      throw new ValidationError(`Módulos inválidos: ${invalid.join(', ')}`);
    }
  }

  let expiresAt: string | null | undefined = body.expires_at;
  if (expiresAt === '') expiresAt = null;
  if (typeof expiresAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
    expiresAt = `${expiresAt}T23:59:59.999Z`;
  }

  const sub = await grantAdminCommercialAccess({
    clinicId,
    actorUserId: req.user!.id,
    origin: body.origin,
    reason: body.reason,
    expiresAt: expiresAt ?? null,
    conditions: body.conditions,
    enabledModules: body.enabled_modules,
  });

  const metadata = extractRequestMetadata(req);
  await createAuditLog({
    user_id: req.user!.id,
    clinic_id: clinicId,
    action: 'ADMIN_HUB_ACCESS_GRANT',
    entity_type: 'clinic_hub_subscriptions',
    entity_id: sub.id,
    new_values: {
      origin: body.origin,
      reason: body.reason,
      expires_at: expiresAt ?? null,
      revenue_eligible: false,
    },
    ...metadata,
  });

  res.status(201).json({
    subscription: serializeSubscription(sub),
    grant: {
      origin: body.origin,
      revenue_eligible: false,
      simulated_payment: false,
    },
  });
});

const proposalItemSchema = z.object({
  item_kind: z.enum(['plan_base', 'module', 'extension', 'capacity_user', 'capacity_unit', 'other']),
  item_key: z.string().trim().min(1).max(80),
  display_name: z.string().trim().min(1).max(200),
  included: z.boolean().optional(),
  quantity: z.number().int().min(0).optional(),
  unit_price_cents: z.number().int().min(0).nullable().optional(),
  is_gratuity: z.boolean().optional(),
  conditions: z.record(z.string(), z.unknown()).optional(),
  sort_order: z.number().int().optional(),
});

const createProposalSchema = z
  .object({
    title: z.string().trim().max(200).optional(),
    notes: z.string().max(4000).nullable().optional(),
    expires_at: z.union([z.string(), z.null()]).optional(),
    send: z.boolean().optional(),
    items: z.array(proposalItemSchema).min(1),
  })
  .strict();

/** POST /admin/clinics/:clinicId/subscription/proposals */
export const postAdminClinicCommercialProposal = asyncHandler(async (req: Request, res: Response) => {
  if (!requirePlatformAdmin(req, res)) return;
  const clinicId = String(req.params.clinicId || '').trim();
  if (!clinicId) throw new ValidationError('clinicId é obrigatório');
  const parsed = createProposalSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
  }
  try {
    const proposal = await createCommercialProposal({
      clinicId,
      actorUserId: req.user!.id,
      title: parsed.data.title,
      notes: parsed.data.notes,
      expiresAt: parsed.data.expires_at ?? null,
      items: parsed.data.items,
      send: parsed.data.send !== false,
    });
    const metadata = extractRequestMetadata(req);
    await createAuditLog({
      user_id: req.user!.id,
      clinic_id: clinicId,
      action: 'ADMIN_HUB_COMMERCIAL_PROPOSAL',
      entity_type: 'hub_platform_commercial_proposals',
      entity_id: proposal.id,
      new_values: { version: proposal.version, status: proposal.status },
      ...metadata,
    });
    res.status(201).json({ proposal });
  } catch (e) {
    if (e instanceof HubPlanError) throw new ValidationError(e.message);
    throw e;
  }
});

/** GET /admin/clinics/:clinicId/subscription/proposals */
export const getAdminClinicCommercialProposals = asyncHandler(async (req: Request, res: Response) => {
  if (!requirePlatformAdmin(req, res)) return;
  const clinicId = String(req.params.clinicId || '').trim();
  if (!clinicId) throw new ValidationError('clinicId é obrigatório');
  const proposals = await listCommercialProposalsForClinic(clinicId);
  res.json({ proposals });
});

const extendTrialSchema = z
  .object({
    expires_at: z.string().trim().min(8),
    reason: z.string().trim().min(3).max(2000),
  })
  .strict();

/** POST /admin/clinics/:clinicId/subscription/extend-trial */
export const postAdminExtendClinicTrial = asyncHandler(async (req: Request, res: Response) => {
  if (!requirePlatformAdmin(req, res)) return;
  const clinicId = String(req.params.clinicId || '').trim();
  if (!clinicId) throw new ValidationError('clinicId é obrigatório');
  const parsed = extendTrialSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
  }
  try {
    const sub = await extendClinicTrial({
      clinicId,
      actorUserId: req.user!.id,
      newExpiresAt: parsed.data.expires_at,
      reason: parsed.data.reason,
    });
    const metadata = extractRequestMetadata(req);
    await createAuditLog({
      user_id: req.user!.id,
      clinic_id: clinicId,
      action: 'ADMIN_HUB_TRIAL_EXTEND',
      entity_type: 'clinic_hub_subscriptions',
      entity_id: sub.id,
      new_values: { expires_at: parsed.data.expires_at, reason: parsed.data.reason },
      ...metadata,
    });
    res.json({ subscription: serializeSubscription(sub) });
  } catch (e) {
    if (e instanceof HubPlanError) throw new ValidationError(e.message);
    throw e;
  }
});
