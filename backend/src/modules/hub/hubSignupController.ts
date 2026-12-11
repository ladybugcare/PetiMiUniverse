import type { Request, Response } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { supabaseAdmin } from '../../config/supabase.js';
import { normalizeCNPJ } from '../../utils/cnpjUtils.js';
import { createAuditLog, extractRequestMetadata } from '../../utils/auditLog.js';
import { asyncHandler } from '../../middleware/errorHandler.js';
import { ValidationError } from '../../utils/errors.js';
import { ensureDefaultGroupJobFunctions } from './hubServiceGroupsController.js';
import {
  createPendingPlanSubscription,
  HubPlanError,
  startClinicTrial,
} from './hubSubscriptionService.js';
import { sendHubSignupConfirmationEmail } from './sendHubSignupConfirmation.js';
import { shouldAutoConfirmAuthEmail } from '../../utils/authEmailPolicy.js';
import {
  assertOnboardingTermsAccepted,
  HUB_TERMS_OF_SERVICE_VERSION,
} from './hubTermsOfService.js';

function resolveHubWebUrl(): string {
  const raw =
    process.env.HUB_WEB_URL?.trim() ||
    process.env.VITE_HUB_WEB_URL?.trim() ||
    process.env.FRONTEND_URL?.trim();
  if (!raw) {
    throw new ValidationError('HUB_WEB_URL não configurada no servidor');
  }
  return raw.replace(/\/$/, '');
}

const hubSignupBodySchema = z.object({
  full_name: z.string().trim().min(2).max(200),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  phone: z.string().trim().max(30).optional().nullable(),
});

const clinicBlockSchema = z.object({
  name: z.string().trim().min(2).max(300),
  cnpj: z.string().trim().min(14).max(20),
  address: z.string().trim().min(3).max(500),
  city: z.string().trim().min(2).max(120),
  state: z.string().trim().min(2).max(2),
  phone: z.string().trim().max(30).optional().nullable(),
  description: z.string().trim().max(2000).optional().nullable(),
});

const unitBlockSchema = z.object({
  name: z.string().trim().min(2).max(300),
  nickname: z.string().trim().min(1).max(100),
  address: z.string().trim().min(3).max(500),
  city: z.string().trim().min(2).max(120),
  state: z.string().trim().min(2).max(2),
  phone: z.string().trim().max(30).optional().nullable(),
  is_main: z.boolean().optional().default(true),
  technical_manager: z.string().trim().min(2).max(200),
});

const hubOnboardingBodySchema = z.object({
  clinic: clinicBlockSchema,
  unit: unitBlockSchema,
  /** Novos estabelecimentos: trial 30 dias (Programa Fundadores encerrado). */
  plan_slug: z.string().trim().max(50).optional(),
  trial_terms_accepted: z.boolean().optional(),
  terms_of_service_accepted: z.boolean().optional(),
  terms_of_service_version: z.string().trim().max(20).optional(),
  /** Alias legado do onboarding Fundador — ignorado; não reinscreve no programa. */
  beta_terms_accepted: z.boolean().optional(),
});

async function ensureClinicUserForSignup(
  userId: string,
  profile: { name: string; email: string; phone?: string | null },
) {
  const nowIso = new Date().toISOString();
  const signupFields = {
    name: profile.name,
    email: profile.email.trim().toLowerCase(),
    phone: profile.phone?.trim() || null,
    onboarding_state: {
      source: 'hub',
      last_step: 'person',
      completed: false,
    },
  };

  const { data: existing, error: fetchError } = await supabaseAdmin
    .from('clinic_users')
    .select('id, status, clinic_id, role')
    .eq('user_id', userId)
    .maybeSingle();

  if (fetchError) throw fetchError;

  if (!existing) {
    const { error: insertError } = await supabaseAdmin.from('clinic_users').insert({
      id: crypto.randomUUID(),
      user_id: userId,
      clinic_id: null,
      unit_id: null,
      role: 'CADMIN',
      status: 'pending_clinic',
      ...signupFields,
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (insertError) throw insertError;
    return;
  }

  if (existing.clinic_id) return;

  const { error: updateError } = await supabaseAdmin
    .from('clinic_users')
    .update({
      clinic_id: null,
      unit_id: null,
      role: 'CADMIN',
      status: 'pending_clinic',
      ...signupFields,
      updated_at: nowIso,
    })
    .eq('id', existing.id);

  if (updateError) throw updateError;
}

/** POST /api/hub/signup — cadastro da pessoa (admin futuro da clínica). */
export const postHubSignup = asyncHandler(async (req: Request, res: Response) => {
  const parsed = hubSignupBodySchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
  }

  const { full_name, email, password, phone } = parsed.data;
  const hubWebUrl = resolveHubWebUrl();
  const emailRedirectTo = `${hubWebUrl}/email-confirmed`;
  const autoConfirm = shouldAutoConfirmAuthEmail({ hubWebUrl });

  const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
    email: email.trim().toLowerCase(),
    password,
    email_confirm: autoConfirm,
    user_metadata: {
      role: 'clinic',
      name: full_name,
      full_name,
      phone: phone?.trim() || null,
    },
  });

  if (authError || !authData?.user) {
    const msg = authError?.message || 'Erro ao criar usuário';
    if (msg.toLowerCase().includes('already') || msg.toLowerCase().includes('registered')) {
      if (!autoConfirm) {
        await sendHubSignupConfirmationEmail(email.trim().toLowerCase(), emailRedirectTo);
        return res.status(200).json({
          success: true,
          message:
            'Se a conta ainda não foi confirmada, enviamos um novo link. Confira a caixa de entrada e o spam.',
          email_confirmed: false,
          needs_onboarding: true,
        });
      }
      return res.status(409).json({ error: 'Este e-mail já está registrado.' });
    }
    return res.status(400).json({ error: msg });
  }

  const userId = authData.user.id;

  try {
    if (!autoConfirm) {
      await sendHubSignupConfirmationEmail(email.trim().toLowerCase(), emailRedirectTo);
    }

    await ensureClinicUserForSignup(userId, {
      name: full_name,
      email: email.trim().toLowerCase(),
      phone: phone?.trim() || null,
    });
  } catch (e) {
    await supabaseAdmin.auth.admin.deleteUser(userId);
    throw e;
  }

  res.status(201).json({
    success: true,
    message: autoConfirm
      ? 'Conta criada. Pode iniciar sessão.'
      : 'Conta criada. Confirme o e-mail para continuar.',
    user_id: userId,
    email_confirmed: autoConfirm,
    needs_onboarding: true,
  });
});

/** POST /api/hub/onboarding/clinic — clínica + primeira unidade (transação lógica). */
export const postHubOnboardingClinic = asyncHandler(async (req: Request, res: Response) => {
  const parsed = hubOnboardingBodySchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
  }

  try {
    assertOnboardingTermsAccepted({
      trial_terms_accepted: parsed.data.trial_terms_accepted,
      terms_of_service_accepted: parsed.data.terms_of_service_accepted,
      terms_of_service_version: parsed.data.terms_of_service_version,
    });
  } catch (termsErr) {
    throw new ValidationError((termsErr as Error).message);
  }

  const userId = req.user!.id;
  const userEmail = req.user!.email || null;
  const { clinic: clinicInput, unit: unitInput } = parsed.data;

  const clinicCnpj = normalizeCNPJ(clinicInput.cnpj);
  if (!clinicCnpj || clinicCnpj.length !== 14) {
    throw new ValidationError('CNPJ inválido');
  }

  const { data: clinicUser, error: clinicUserError } = await supabaseAdmin
    .from('clinic_users')
    .select('id, role, clinic_id, status')
    .eq('user_id', userId)
    .eq('role', 'CADMIN')
    .maybeSingle();

  if (clinicUserError || !clinicUser) {
    return res.status(403).json({ error: 'Sem permissão para concluir o cadastro da clínica.' });
  }

  if (clinicUser.clinic_id) {
    return res.status(400).json({ error: 'Cadastro da clínica já foi concluído.' });
  }

  const { data: cnpjTaken } = await supabaseAdmin
    .from('clinics')
    .select('id')
    .eq('cnpj', clinicCnpj)
    .maybeSingle();

  if (cnpjTaken) {
    return res.status(409).json({ error: 'CNPJ já registado noutra clínica.' });
  }

  const finalClinicId = userId;

  const { data: newClinic, error: createClinicError } = await supabaseAdmin
    .from('clinics')
    .insert({
      id: finalClinicId,
      name: clinicInput.name,
      cnpj: clinicCnpj,
      address: clinicInput.address,
      city: clinicInput.city,
      state: clinicInput.state.toUpperCase(),
      phone: clinicInput.phone?.trim() || null,
      description: clinicInput.description?.trim() || null,
      email: userEmail,
      status: 'pending_unit',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .select()
    .single();

  if (createClinicError) {
    if (createClinicError.code === '23505') {
      return res.status(409).json({ error: 'Clínica ou CNPJ já existente.' });
    }
    return res.status(500).json({ error: 'Erro ao criar clínica.' });
  }

  const nickname = unitInput.nickname.trim();
  const { data: existingNick } = await supabaseAdmin
    .from('units')
    .select('id')
    .eq('clinic_id', finalClinicId)
    .eq('nickname', nickname)
    .maybeSingle();

  if (existingNick) {
    await supabaseAdmin.from('clinics').delete().eq('id', finalClinicId);
    return res.status(400).json({ error: 'Já existe uma unidade com este apelido.' });
  }

  const { data: unit, error: unitError } = await supabaseAdmin
    .from('units')
    .insert({
      clinic_id: finalClinicId,
      name: unitInput.name,
      nickname,
      address: unitInput.address,
      city: unitInput.city,
      state: unitInput.state.toUpperCase(),
      phone: unitInput.phone?.trim() || null,
      is_main: unitInput.is_main !== false,
      technical_manager: unitInput.technical_manager.trim(),
      status: 'active',
    })
    .select()
    .single();

  if (unitError) {
    await supabaseAdmin.from('clinics').delete().eq('id', finalClinicId);
    return res.status(500).json({ error: 'Erro ao criar unidade.' });
  }

  await supabaseAdmin
    .from('clinics')
    .update({ status: 'active', updated_at: new Date().toISOString() })
    .eq('id', finalClinicId);

  const nowIso = new Date().toISOString();
  const { data: updatedCu, error: updateCuError } = await supabaseAdmin
    .from('clinic_users')
    .update({
      clinic_id: finalClinicId,
      unit_id: unit.id,
      status: 'active',
      first_login_completed_at: nowIso,
      onboarding_state: {
        last_step: 'unit',
        completed: true,
        completed_at: nowIso,
        source: 'hub_onboarding',
      },
      updated_at: nowIso,
    })
    .eq('id', clinicUser.id)
    .select()
    .single();

  if (updateCuError || !updatedCu) {
    await supabaseAdmin.from('units').delete().eq('id', unit.id);
    await supabaseAdmin.from('clinics').delete().eq('id', finalClinicId);
    return res.status(500).json({ error: 'Erro ao vincular utilizador à clínica.' });
  }

  try {
    await ensureDefaultGroupJobFunctions(finalClinicId);
  } catch (bootstrapErr) {
    console.warn('[hub_onboarding] ensureDefaultGroupJobFunctions', bootstrapErr);
  }

  const planSlug = (parsed.data.plan_slug || 'trial').trim().toLowerCase();
  let subscription = null;
  try {
    if (planSlug && planSlug !== 'trial' && planSlug !== 'beta') {
      subscription = await createPendingPlanSubscription(finalClinicId, planSlug);
    } else {
      // Programa Fundadores encerrado: novos clientes entram em trial convencional.
      subscription = await startClinicTrial({
        clinicId: finalClinicId,
        actorUserId: req.user!.id,
        termsAcceptance: {
          terms_of_service_version: HUB_TERMS_OF_SERVICE_VERSION,
          terms_of_service_accepted_at: new Date().toISOString(),
          terms_of_service_accepted_by_user_id: req.user!.id,
        },
      });
    }
  } catch (subErr) {
    await supabaseAdmin.from('units').delete().eq('id', unit.id);
    await supabaseAdmin.from('clinics').delete().eq('id', finalClinicId);
    await supabaseAdmin
      .from('clinic_users')
      .update({
        clinic_id: null,
        unit_id: null,
        status: 'pending_clinic',
        updated_at: new Date().toISOString(),
      })
      .eq('id', clinicUser.id);
    if (subErr instanceof HubPlanError) throw new ValidationError(subErr.message);
    throw subErr;
  }

  const adminFullName =
    (req.user as { user_metadata?: { full_name?: string; name?: string } })?.user_metadata?.full_name ||
    (req.user as { user_metadata?: { name?: string } })?.user_metadata?.name ||
    clinicInput.name;

  try {
    const { data: existingStaff } = await supabaseAdmin
      .from('hub_staff_members')
      .select('id')
      .eq('clinic_id', finalClinicId)
      .eq('clinic_user_id', clinicUser.id)
      .is('deleted_at', null)
      .maybeSingle();

    if (!existingStaff) {
      await supabaseAdmin.from('hub_staff_members').insert({
        clinic_id: finalClinicId,
        full_name: adminFullName,
        job_title: 'Administrador',
        professional_kind: 'reception',
        active: true,
        has_hub_access: true,
        hub_access_email: userEmail,
        hub_access_role: 'CADMIN',
        default_unit_id: unit.id,
        clinic_user_id: clinicUser.id,
        accepts_appointments: false,
      });
    }
  } catch (staffErr) {
    console.warn('[hub_onboarding] ensure admin staff member', staffErr);
  }

  const metadata = extractRequestMetadata(req);
  await createAuditLog({
    user_id: userId,
    clinic_id: finalClinicId,
    unit_id: unit.id,
    action: 'HUB_ONBOARDING_CLINIC',
    entity_type: 'unit',
    entity_id: unit.id,
    new_values: { clinic: newClinic, unit },
    ...metadata,
  });

  res.status(201).json({
    clinic: newClinic,
    unit,
    clinicUser: updatedCu,
    subscription: subscription
      ? {
          status: subscription.status,
          is_beta: subscription.is_beta,
          base_plan_slug: subscription.hub_platform_plans?.slug ?? 'beta',
          enabled_modules: subscription.enabled_modules,
          beta_free_until: subscription.beta_free_until,
        }
      : null,
    message: 'Clínica e unidade cadastradas com sucesso.',
  });
});
