import { z } from 'zod';
import { supabaseAdmin } from '../../../../config/supabase';
import { checkPermission } from '../../../../middleware/authMiddleware';
import { registerAction } from '../registry';
import type { ActionContext, ActionResult } from '../types';

export const IDENTITY_IDS = {
  whoami: 'auth.whoami',
} as const;

const WHOAMI_PERMISSIONS = [
  'hub.clinic.read',
  'hub.clinic.write',
  'grooming.queue.read',
  'grooming.queue.manage',
] as const;

let registered = false;

export function resetIdentityActionsRegistrationForTests(): void {
  registered = false;
}

export function petmiRuntimeEnvironment(env: NodeJS.ProcessEnv = process.env): string {
  const railway = env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT;
  if (railway) return railway;
  if (env.PETMI_ENV) return env.PETMI_ENV;
  return env.NODE_ENV || 'unknown';
}

export function clinicalProfileId(opts: { userId: string; clinicId: string; unitId: string }): string {
  return `${opts.userId}:${opts.clinicId}:${opts.unitId}`;
}

async function whoami(ctx: ActionContext): Promise<ActionResult> {
  const [{ data: authUser }, { data: clinic }, { data: unit }, { data: membership }] = await Promise.all([
    supabaseAdmin.auth.admin.getUserById(ctx.userId),
    supabaseAdmin.from('clinics').select('id, name').eq('id', ctx.clinicId).maybeSingle(),
    supabaseAdmin.from('units').select('id, name, clinic_id').eq('id', ctx.unitId).maybeSingle(),
    supabaseAdmin
      .from('clinic_users')
      .select('role, operational_areas, status')
      .eq('user_id', ctx.userId)
      .eq('clinic_id', ctx.clinicId)
      .eq('status', 'active')
      .maybeSingle(),
  ]);

  if (!membership) {
    return { status: 'forbidden', message: 'A conta conectada não está ativa nesta clínica.' };
  }
  if (unit && (unit as { clinic_id?: string }).clinic_id && (unit as { clinic_id: string }).clinic_id !== ctx.clinicId) {
    return { status: 'forbidden', message: 'A unidade da conexão não pertence a esta clínica.' };
  }

  const permissions: string[] = [];
  for (const permission of WHOAMI_PERMISSIONS) {
    if (await checkPermission(ctx.userId, ctx.clinicId, permission)) permissions.push(permission);
  }

  const email = authUser?.user?.email ?? null;
  const clinicName = (clinic as { name?: string } | null)?.name ?? null;
  const unitName = (unit as { name?: string } | null)?.name ?? null;
  const environment = petmiRuntimeEnvironment();
  const profileId = clinicalProfileId({ userId: ctx.userId, clinicId: ctx.clinicId, unitId: ctx.unitId });
  const nickname = [clinicName, unitName, environment].filter(Boolean).join(' · ') || undefined;

  return {
    status: 'executed',
    message: 'Conta OAuth conectada.',
    data: {
      id: profileId,
      email,
      name: email,
      nickname,
      clinic_id: ctx.clinicId,
      clinic_name: clinicName,
      unit_id: ctx.unitId,
      unit_name: unitName,
      role: (membership as { role?: string }).role ?? null,
      permissions,
      environment,
      connection_id: ctx.connectionId ?? null,
      profile: {
        id: profileId,
        ...(email ? { email, name: email } : {}),
        ...(nickname ? { nickname } : {}),
      },
    },
  };
}

export function registerIdentityActions(): void {
  if (registered) return;
  registered = true;

  registerAction({
    id: IDENTITY_IDS.whoami,
    description:
      'Identifica a conta OAuth conectada: e-mail, estabelecimento, unidade, permissões e ambiente. Não aceita seletor de conta.',
    kind: 'read',
    inputSchema: z.object({}),
    permissions: [],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    mcpMeta: { 'openai/profile': true },
    mcpOutputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        email: { type: 'string' },
        nickname: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: whoami,
  });
}
