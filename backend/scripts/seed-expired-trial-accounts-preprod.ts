/**
 * Seed Preprod — contas Hub com trial já expirado (QA comercial).
 *
 * Contas:
 * - planobetsolo@petmi.com / Test1234  — trial expirou ontem
 * - planohecsolo@petmi.com / Test1234  — trial expirou ontem
 * - planoletsolo@petmi.com / Test1234  — trial expirou ontem
 * - planoexpirado@petmi.com / Test1234 — trial expirou há 2 dias
 * - planoexpirado15@petmi.com / Test1234 — trial expirou há 15 dias
 *
 * Uso (pasta backend):
 *   npx tsx scripts/seed-expired-trial-accounts-preprod.ts
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve(__dirname, '..');
const PREPROD_ENV = path.join(ROOT, '.env.preprod.local');

if (!fs.existsSync(PREPROD_ENV)) {
  console.error('Falta backend/.env.preprod.local');
  process.exit(2);
}

dotenv.config({ path: PREPROD_ENV, override: true });

const SUPABASE_URL = process.env.SUPABASE_URL?.trim();
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY ausentes em .env.preprod.local');
  process.exit(2);
}

if (!SUPABASE_URL.includes('afstcbhcbrkvbihtjbww')) {
  console.error(
    `Recusa: SUPABASE_URL não parece Preprod (${SUPABASE_URL}). Abortando para não tocar prod.`,
  );
  process.exit(2);
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const PASSWORD = 'Test1234';
const MARKER = 'seed-expired-trial-accounts';
/** Essencial (slug solo) — mesmo UUID do catálogo. */
const ESSENCIAL_PLAN_ID = 'a1000000-0000-4000-8000-000000000002';
const TRIAL_MODULES = ['hub_core', 'clinic', 'grooming', 'boarding'] as const;

type AccountSpec = {
  email: string;
  name: string;
  clinicName: string;
  /** CNPJ só com 14 dígitos (formato; sem DV). */
  cnpj: string;
  /** Dias desde a expiração do trial (1 = ontem). */
  expiredDaysAgo: number;
};

const ACCOUNTS: AccountSpec[] = [
  {
    email: 'planobetsolo@petmi.com',
    name: 'Plano BET Solo',
    clinicName: 'Clínica QA BET Solo',
    cnpj: '55000000000001',
    expiredDaysAgo: 1,
  },
  {
    email: 'planohecsolo@petmi.com',
    name: 'Plano HEC Solo',
    clinicName: 'Clínica QA HEC Solo',
    cnpj: '55000000000002',
    expiredDaysAgo: 1,
  },
  {
    email: 'planoletsolo@petmi.com',
    name: 'Plano LET Solo',
    clinicName: 'Clínica QA LET Solo',
    cnpj: '55000000000003',
    expiredDaysAgo: 1,
  },
  {
    email: 'planoexpirado@petmi.com',
    name: 'Plano Expirado 2d',
    clinicName: 'Clínica QA Trial −2d',
    cnpj: '55000000000004',
    expiredDaysAgo: 2,
  },
  {
    email: 'planoexpirado15@petmi.com',
    name: 'Plano Expirado 15d',
    clinicName: 'Clínica QA Trial −15d',
    cnpj: '55000000000005',
    expiredDaysAgo: 15,
  },
];

function daysAgoIso(days: number, hourUtc = 15): string {
  const d = new Date();
  d.setUTCHours(hourUtc, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}

async function findAuthUserId(email: string): Promise<string | null> {
  const normalized = email.trim().toLowerCase();
  let page = 1;
  for (;;) {
    const listed = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (listed.error) throw listed.error;
    const hit = listed.data.users.find((u) => u.email?.toLowerCase() === normalized);
    if (hit) return hit.id;
    if (listed.data.users.length < 200) break;
    page += 1;
    if (page > 30) break;
  }
  return null;
}

async function ensureAuthUser(email: string, name: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  const created = await admin.auth.admin.createUser({
    email: normalized,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: {
      role: 'clinic',
      name,
      full_name: name,
      source: MARKER,
    },
  });

  if (created.data.user?.id) {
    return created.data.user.id;
  }

  const msg = (created.error?.message || '').toLowerCase();
  if (!msg.includes('already') && !msg.includes('registered')) {
    throw new Error(`createUser ${normalized}: ${created.error?.message}`);
  }

  const existingId = await findAuthUserId(normalized);
  if (!existingId) throw new Error(`Usuário já existia mas não foi encontrado: ${normalized}`);

  const updated = await admin.auth.admin.updateUserById(existingId, {
    password: PASSWORD,
    email_confirm: true,
    user_metadata: {
      role: 'clinic',
      name,
      full_name: name,
      source: MARKER,
    },
  });
  if (updated.error) throw updated.error;
  return existingId;
}

async function ensureClinic(args: {
  id: string;
  name: string;
  cnpj: string;
  email: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const { data: existing } = await admin.from('clinics').select('id').eq('id', args.id).maybeSingle();
  if (existing) {
    const { error } = await admin
      .from('clinics')
      .update({
        name: args.name,
        email: args.email,
        status: 'active',
        updated_at: now,
      })
      .eq('id', args.id);
    if (error) throw error;
    return;
  }

  const { data: byCnpj } = await admin.from('clinics').select('id').eq('cnpj', args.cnpj).maybeSingle();
  if (byCnpj && byCnpj.id !== args.id) {
    throw new Error(`CNPJ ${args.cnpj} já usado por clínica ${byCnpj.id}`);
  }

  const { error } = await admin.from('clinics').insert({
    id: args.id,
    name: args.name,
    cnpj: args.cnpj,
    email: args.email,
    address: 'Rua QA Trial Expirado, 100',
    city: 'São Paulo',
    state: 'SP',
    phone: '11999990000',
    status: 'active',
    technical_manager: `${args.name} RT`,
    created_at: now,
    updated_at: now,
  });
  if (error) throw error;
}

async function ensureUnit(clinicId: string): Promise<string> {
  const nickname = 'matriz';
  const { data: existing } = await admin
    .from('units')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('nickname', nickname)
    .maybeSingle();
  if (existing?.id) return existing.id as string;

  const { data, error } = await admin
    .from('units')
    .insert({
      clinic_id: clinicId,
      name: 'Unidade Matriz',
      nickname,
      address: 'Rua QA Trial Expirado, 100',
      city: 'São Paulo',
      state: 'SP',
      phone: '11999990000',
      is_main: true,
      technical_manager: 'RT QA',
      status: 'active',
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id as string;
}

async function ensureClinicUser(args: {
  userId: string;
  clinicId: string;
  unitId: string;
  email: string;
  name: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const { data: existing } = await admin
    .from('clinic_users')
    .select('id')
    .eq('user_id', args.userId)
    .maybeSingle();

  const row = {
    user_id: args.userId,
    clinic_id: args.clinicId,
    unit_id: args.unitId,
    role: 'CADMIN',
    status: 'active',
    name: args.name,
    email: args.email.toLowerCase(),
    first_login_completed_at: now,
    onboarding_state: { source: MARKER, completed: true, last_step: 'unit' },
    updated_at: now,
  };

  if (existing?.id) {
    const { error } = await admin.from('clinic_users').update(row).eq('id', existing.id);
    if (error) throw error;
    return;
  }

  const { error } = await admin.from('clinic_users').insert({
    id: crypto.randomUUID(),
    ...row,
    created_at: now,
  });
  if (error) throw error;
}

async function ensureExpiredTrial(args: {
  clinicId: string;
  actorUserId: string;
  expiredDaysAgo: number;
}): Promise<{ expiresAt: string; startedAt: string }> {
  const expiresAt = daysAgoIso(args.expiredDaysAgo);
  const startedAt = daysAgoIso(args.expiredDaysAgo + 30);
  const now = new Date().toISOString();

  const conditions = {
    trial_consumed: true,
    trial_started_at: startedAt,
    trial_ends_at: expiresAt,
    revenue_eligible: false,
    esencial_equivalent: true,
    seed_marker: MARKER,
    origin_history: [{ origin: 'trial', reason: 'Seed trial expirado', at: now }],
  };

  const payload = {
    clinic_id: args.clinicId,
    base_plan_id: ESSENCIAL_PLAN_ID,
    pending_plan_id: null,
    status: 'trialing',
    is_beta: false,
    enabled_modules: [...TRIAL_MODULES],
    started_at: startedAt,
    canceled_at: null,
    access_grant_origin: 'trial',
    access_grant_reason: `Trial 30 dias — expirado há ${args.expiredDaysAgo}d (seed QA)`,
    access_grant_actor_user_id: args.actorUserId,
    access_grant_expires_at: expiresAt,
    access_grant_granted_at: startedAt,
    access_grant_conditions: conditions,
    updated_at: now,
  };

  const { data: existing } = await admin
    .from('clinic_hub_subscriptions')
    .select('id')
    .eq('clinic_id', args.clinicId)
    .maybeSingle();

  if (existing?.id) {
    const { error } = await admin
      .from('clinic_hub_subscriptions')
      .update(payload)
      .eq('clinic_id', args.clinicId);
    if (error) throw error;
  } else {
    const { error } = await admin.from('clinic_hub_subscriptions').insert({
      ...payload,
      created_at: now,
    });
    if (error) throw error;
  }

  return { expiresAt, startedAt };
}

async function provision(spec: AccountSpec) {
  const email = spec.email.trim().toLowerCase();
  const userId = await ensureAuthUser(email, spec.name);
  const clinicId = userId;

  await ensureClinic({
    id: clinicId,
    name: spec.clinicName,
    cnpj: spec.cnpj,
    email,
  });
  const unitId = await ensureUnit(clinicId);
  await ensureClinicUser({
    userId,
    clinicId,
    unitId,
    email,
    name: spec.name,
  });
  const trial = await ensureExpiredTrial({
    clinicId,
    actorUserId: userId,
    expiredDaysAgo: spec.expiredDaysAgo,
  });

  console.log(
    `OK  ${email}  clinic=${clinicId.slice(0, 8)}…  expires_at=${trial.expiresAt} (−${spec.expiredDaysAgo}d)`,
  );
}

async function main() {
  console.log(`→ Preprod ${SUPABASE_URL}`);
  console.log(`→ ${ACCOUNTS.length} contas com trial expirado\n`);
  for (const spec of ACCOUNTS) {
    await provision(spec);
  }
  console.log('\nSenha de todas: Test1234');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
