import { supabaseAdmin } from '../../config/supabase.js';
import {
  ALL_HUB_MODULES,
  ESSENCIAL_PLAN_SLUG,
  PAST_DUE_GRACE_DAYS,
  TRIAL_DURATION_DAYS,
  TRIAL_ESSENCIAL_MODULES,
  defaultModulesForPlanSlug,
  entitlementsForSoloPrimary,
  isSoloPrimaryModule,
  mergePaidLaunchCatalog,
  parsePlanConfig,
  type HubModuleSlug,
  type HubPlanConfig,
  type SoloPrimaryModule,
} from './hubPlanDefaults.js';
import {
  cancelMercadoPagoPreapproval,
  mercadoPagoConfigured,
} from './hubMercadoPago.js';
import {
  computeAccessModeFromCommercialState,
  resolveAccessGrantOrigin,
  subscriptionUserFacingNotice,
  type HubAccessGrantOrigin,
  type HubCommercialRestriction,
} from './hubCommercialAccess.js';
import {
  appendAccessOriginHistory,
  draftContractedFromIntent,
  insertContractSnapshot,
} from './hubContractSnapshot.js';
import { getUserCapacitySnapshot } from './hubCapacity.js';
import { isFounderProgramMember, withFounderProgramMember } from './hubFounderProgram.js';

export { isFounderProgramMember } from './hubFounderProgram.js';

export { ALL_HUB_MODULES, type HubModuleSlug };
export { VET_SOLO_PLAN_SLUG, VET_SOLO_PLAN_ID } from './hubPlanDefaults.js';
export type { HubAccessGrantOrigin, HubCommercialRestriction };

export const BETA_PLAN_SLUG = 'beta';
export const BETA_PLAN_ID = 'a1000000-0000-4000-8000-000000000001';

export type HubSubscriptionStatus =
  | 'beta'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'pending_payment'
  | 'suspended';

export type HubAccessMode = 'full' | 'soft_lock' | 'read_history';

export type ClinicHubSubscriptionRow = {
  id: string;
  clinic_id: string;
  base_plan_id: string;
  status: HubSubscriptionStatus;
  is_beta: boolean;
  beta_free_until: string | null;
  beta_discount_percent: number | null;
  override_monthly_cents: number | null;
  beta_notes: string | null;
  enabled_modules: string[];
  started_at: string;
  canceled_at: string | null;
  created_at: string;
  updated_at: string;
  mp_preapproval_id?: string | null;
  pending_plan_id?: string | null;
  current_period_end?: string | null;
  access_grant_origin?: HubAccessGrantOrigin | null;
  access_grant_reason?: string | null;
  access_grant_actor_user_id?: string | null;
  access_grant_expires_at?: string | null;
  access_grant_conditions?: Record<string, unknown> | null;
  access_grant_granted_at?: string | null;
  current_contract_snapshot_id?: string | null;
  pending_contract_snapshot_id?: string | null;
  hub_platform_plans?: {
    slug: string;
    name: string;
    max_units: number | null;
    max_users: number | null;
    monthly_price_cents?: number | null;
    plan_config?: unknown;
  } | null;
};

export type HubSubscriptionSessionPayload = {
  status: HubSubscriptionStatus;
  is_beta: boolean;
  /** Participação no Programa Parceiros Fundadores (persistente). */
  founder_program_member: boolean;
  base_plan_slug: string | null;
  enabled_modules: string[];
  beta_free_until: string | null;
  disabled_operational_areas: string[];
  max_units: number | null;
  max_users: number | null;
  usage: { units: number; users: number };
  /** Assentos: ativos + reservas (convite/staff Hub), dedupe por pessoa. */
  capacity_users?: {
    active_seats: number;
    reserved_seats: number;
    consumed_seats: number;
    available_seats: number | null;
    exceeded: boolean;
  };
  limits_exceeded: { units: boolean; users: boolean };
  access_mode: HubAccessMode;
  plan_config: HubPlanConfig | null;
  access_grant_origin?: HubAccessGrantOrigin | null;
  commercial_restriction?: HubCommercialRestriction;
  notice_code?: string | null;
};

export type HubEntitlementSnapshot = {
  status: HubSubscriptionStatus;
  is_beta: boolean;
  base_plan_slug: string | null;
  enabled_modules: string[];
  disabled_operational_areas: string[];
  max_units: number | null;
  max_users: number | null;
  access_mode: HubAccessMode;
  commercial_restriction?: HubCommercialRestriction;
  access_grant_origin?: HubAccessGrantOrigin | null;
};

export type HubPlatformPlanPublic = {
  slug: string;
  name: string;
  description: string | null;
  max_units: number | null;
  max_users: number | null;
  monthly_price_cents: number | null;
  sort_order: number;
  plan_config?: HubPlanConfig | null;
};

export type HubPlatformModulePublic = {
  slug: string;
  name: string;
  description: string | null;
  monthly_price_cents: number | null;
  maps_to_entitlement: string;
  sort_order: number;
};

const ACTIVE_STATUSES = new Set<HubSubscriptionStatus>(['beta', 'trialing', 'active']);

const PLAN_EMBED =
  'hub_platform_plans!clinic_hub_subscriptions_base_plan_id_fkey';

const GRANT_COLS =
  'access_grant_origin, access_grant_reason, access_grant_actor_user_id, access_grant_expires_at, access_grant_conditions, access_grant_granted_at';

const LEGACY_SUBSCRIPTION_SELECT =
  `id, clinic_id, base_plan_id, status, is_beta, beta_free_until, beta_discount_percent, override_monthly_cents, beta_notes, enabled_modules, started_at, canceled_at, created_at, updated_at, ${PLAN_EMBED}(slug, name, max_units, max_users)`;

const SUBSCRIPTION_SELECT =
  `id, clinic_id, base_plan_id, status, is_beta, beta_free_until, beta_discount_percent, override_monthly_cents, beta_notes, enabled_modules, started_at, canceled_at, created_at, updated_at, mp_preapproval_id, pending_plan_id, current_period_end, current_contract_snapshot_id, pending_contract_snapshot_id, ${GRANT_COLS}, ${PLAN_EMBED}(slug, name, max_units, max_users, monthly_price_cents, plan_config)`;

function missingMercadoPagoColumns(error: { message?: string } | null): boolean {
  const msg = error?.message || '';
  return (
    msg.includes('mp_preapproval_id') ||
    msg.includes('pending_plan_id') ||
    msg.includes('current_period_end') ||
    msg.includes('pending_payment') ||
    msg.includes('access_grant_') ||
    msg.includes('current_contract_snapshot_id') ||
    msg.includes('pending_contract_snapshot_id')
  );
}

function missingPlanConfigColumn(error: { message?: string } | null): boolean {
  const msg = error?.message || '';
  return msg.includes('plan_config');
}

export class HubPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HubPlanError';
  }
}

export function getHubSubscriptionMode(): 'beta_only' | 'catalog' {
  const raw = (process.env.HUB_SUBSCRIPTION_MODE || 'beta_only').trim().toLowerCase();
  return raw === 'catalog' ? 'catalog' : 'beta_only';
}

function normalizeModules(modules: string[] | null | undefined): string[] {
  const set = new Set((modules || []).map((m) => String(m).trim()).filter(Boolean));
  if (!set.has('hub_core')) set.add('hub_core');
  return Array.from(set);
}

function normalizePlanJoin(
  raw:
    | ClinicHubSubscriptionRow['hub_platform_plans']
    | ClinicHubSubscriptionRow['hub_platform_plans'][]
    | null
    | undefined,
): ClinicHubSubscriptionRow['hub_platform_plans'] {
  if (!raw) return null;
  if (Array.isArray(raw)) return raw[0] ?? null;
  return raw;
}

function mapSubscriptionRow(data: Record<string, unknown>): ClinicHubSubscriptionRow {
  const row = data as ClinicHubSubscriptionRow;
  return {
    ...row,
    enabled_modules: normalizeModules(row.enabled_modules),
    hub_platform_plans: normalizePlanJoin(row.hub_platform_plans as never),
  };
}

export function resolvePlanConfig(sub: ClinicHubSubscriptionRow | null): HubPlanConfig {
  const slug = sub?.hub_platform_plans?.slug ?? null;
  const base = parsePlanConfig(slug, sub?.hub_platform_plans?.plan_config);
  if (!sub) return base;

  // Trial Essencial-equivalente: operação completa.
  if (sub.status === 'trialing' && sub.access_grant_origin === 'trial') {
    return {
      ...base,
      default_modules: [...TRIAL_ESSENCIAL_MODULES],
      locked_modules: false,
      disabled_operational_areas: [],
      unit_label: 'unidade',
    };
  }

  // Solo: módulo incluso escolhido (não usa só o seed fixo clinic).
  const primaryRaw = sub.access_grant_conditions?.solo_primary_module;
  if (slug === 'vet_solo' && typeof primaryRaw === 'string' && isSoloPrimaryModule(primaryRaw)) {
    const solo = entitlementsForSoloPrimary(primaryRaw);
    return {
      ...base,
      default_modules: solo.enabled_modules,
      locked_modules: true,
      disabled_operational_areas: solo.disabled_operational_areas,
    };
  }
  return base;
}

export function trialExpiresAtIso(from = new Date(), days = TRIAL_DURATION_DAYS): string {
  const d = new Date(from.getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

/** Cobrança adiada: se trial ainda válido, retorna o instante em que a cobrança pode começar. */
export function deferredBillingStartForSubscription(
  sub: ClinicHubSubscriptionRow | null | undefined,
  now = Date.now(),
): string | null {
  if (!sub || sub.status !== 'trialing') return null;
  const exp = sub.access_grant_expires_at || sub.beta_free_until;
  if (!exp) return null;
  const t = new Date(exp).getTime();
  if (Number.isNaN(t) || t <= now) return null;
  return new Date(t).toISOString();
}

export function computeAccessMode(sub: ClinicHubSubscriptionRow): HubAccessMode {
  return computeCommercialAccess(sub).access_mode;
}

export function computeCommercialAccess(sub: ClinicHubSubscriptionRow): {
  access_mode: HubAccessMode;
  commercial_restriction: HubCommercialRestriction;
  access_grant_origin: HubAccessGrantOrigin | null;
} {
  const origin = resolveAccessGrantOrigin({
    is_beta: sub.is_beta,
    status: sub.status,
    access_grant_origin: sub.access_grant_origin,
    mp_preapproval_id: sub.mp_preapproval_id,
  });
  const resolved = computeAccessModeFromCommercialState({
    status: sub.status,
    is_beta: sub.is_beta,
    access_grant_origin: origin,
    access_grant_expires_at: sub.access_grant_expires_at,
    current_period_end: sub.current_period_end,
    updated_at: sub.updated_at,
    pastDueGraceDays: PAST_DUE_GRACE_DAYS,
  });
  return {
    ...resolved,
    access_grant_origin: origin,
  };
}

export async function countClinicUnits(clinicId: string): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from('units')
    .select('id', { count: 'exact', head: true })
    .eq('clinic_id', clinicId);
  if (error) {
    console.error('[hubSubscription] countClinicUnits', error);
    throw error;
  }
  return count ?? 0;
}

export async function countClinicActiveUsers(clinicId: string): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from('clinic_users')
    .select('id', { count: 'exact', head: true })
    .eq('clinic_id', clinicId)
    .eq('status', 'active');
  if (error) {
    console.error('[hubSubscription] countClinicActiveUsers', error);
    throw error;
  }
  return count ?? 0;
}

export async function getClinicSubscription(
  clinicId: string,
): Promise<ClinicHubSubscriptionRow | null> {
  let { data, error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .select(SUBSCRIPTION_SELECT)
    .eq('clinic_id', clinicId)
    .maybeSingle();

  if (error && (missingMercadoPagoColumns(error) || missingPlanConfigColumn(error))) {
    const legacy = await supabaseAdmin
      .from('clinic_hub_subscriptions')
      .select(LEGACY_SUBSCRIPTION_SELECT)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    data = legacy.data as typeof data;
    error = legacy.error;
  }

  if (error) {
    console.error('[hubSubscription] getClinicSubscription', error);
    throw error;
  }
  if (!data) return null;
  return mapSubscriptionRow(data as Record<string, unknown>);
}

export async function createBetaSubscription(
  clinicId: string,
  options?: { notes?: string | null },
): Promise<ClinicHubSubscriptionRow> {
  const existing = await getClinicSubscription(clinicId);
  if (existing) return existing;

  const now = new Date().toISOString();
  const baseInsert = {
    clinic_id: clinicId,
    base_plan_id: BETA_PLAN_ID,
    status: 'beta' as const,
    is_beta: true,
    beta_free_until: null,
    beta_notes: options?.notes ?? 'Programa Beta (pré-MVP)',
    enabled_modules: [...ALL_HUB_MODULES],
    started_at: now,
    created_at: now,
    updated_at: now,
  };
  let { data, error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .insert({
      ...baseInsert,
      access_grant_origin: 'founder_beta',
      access_grant_reason: options?.notes ?? 'Programa Beta / Parceiro Fundador',
      access_grant_granted_at: now,
      access_grant_conditions: withFounderProgramMember({
        revenue_eligible: false,
      }),
    })
    .select(LEGACY_SUBSCRIPTION_SELECT)
    .single();

  if (error && missingMercadoPagoColumns(error)) {
    const legacy = await supabaseAdmin
      .from('clinic_hub_subscriptions')
      .insert(baseInsert)
      .select(LEGACY_SUBSCRIPTION_SELECT)
      .single();
    data = legacy.data;
    error = legacy.error;
  }

  if (error) {
    if (error.code === '23505') {
      const again = await getClinicSubscription(clinicId);
      if (again) return again;
    }
    console.error('[hubSubscription] createBetaSubscription', error);
    throw error;
  }

  return mapSubscriptionRow(data as Record<string, unknown>);
}

export async function getEnabledModules(clinicId: string): Promise<string[]> {
  const sub = await getClinicSubscription(clinicId);
  if (!sub) return ['hub_core'];
  // Direitos adquiridos permanecem para continuidade mesmo após encerramento comercial.
  return normalizeModules(sub.enabled_modules);
}

export async function organizationHasModule(
  clinicId: string,
  moduleSlug: string,
): Promise<boolean> {
  const modules = await getEnabledModules(clinicId);
  return modules.includes(moduleSlug);
}

export async function isSubscriptionActive(clinicId: string): Promise<boolean> {
  const sub = await getClinicSubscription(clinicId);
  return Boolean(sub && ACTIVE_STATUSES.has(sub.status));
}

async function loadCurrentContractSnapshotModules(snapshotId: string | null | undefined): Promise<{
  enabled_modules: string[] | null;
  max_units: number | null;
  max_users: number | null;
  plan_slug: string | null;
} | null> {
  if (!snapshotId) return null;
  const { data, error } = await supabaseAdmin
    .from('hub_platform_contract_snapshots')
    .select('enabled_modules, max_units, max_users, plan_slug, lifecycle_role')
    .eq('id', snapshotId)
    .maybeSingle();
  if (error || !data) return null;
  // Quote pendente nunca concede — só current pointer (já filtrado pelo caller).
  const modules = Array.isArray(data.enabled_modules)
    ? normalizeModules(data.enabled_modules as string[])
    : null;
  return {
    enabled_modules: modules,
    max_units: data.max_units != null ? Number(data.max_units) : null,
    max_users: data.max_users != null ? Number(data.max_users) : null,
    plan_slug: data.plan_slug ? String(data.plan_slug) : null,
  };
}

export async function getClinicEntitlementSnapshot(
  clinicId: string,
): Promise<HubEntitlementSnapshot> {
  const sub = await getClinicSubscription(clinicId);
  if (!sub) {
    return {
      status: 'canceled',
      is_beta: false,
      base_plan_slug: null,
      enabled_modules: ['hub_core'],
      disabled_operational_areas: [],
      max_units: null,
      max_users: null,
      access_mode: 'read_history',
    };
  }
  const cfg = resolvePlanConfig(sub);
  const plan = sub.hub_platform_plans;
  const commercial = computeCommercialAccess(sub);
  const fromSnap = await loadCurrentContractSnapshotModules(sub.current_contract_snapshot_id);
  const enabled_modules =
    fromSnap?.enabled_modules?.length
      ? fromSnap.enabled_modules
      : normalizeModules(sub.enabled_modules);
  // Snapshot vigente (ex.: proposta aceita com capacidade) prevalece mesmo em Fundador.
  // Sem snapshot: Fundador/beta segue sem teto.
  const max_units =
    fromSnap?.max_units != null
      ? fromSnap.max_units
      : sub.is_beta
        ? null
        : (plan?.max_units ?? null);
  const max_users =
    fromSnap?.max_users != null
      ? fromSnap.max_users
      : sub.is_beta
        ? null
        : (plan?.max_users ?? null);
  return {
    status: sub.status,
    is_beta: sub.is_beta,
    base_plan_slug: fromSnap?.plan_slug || plan?.slug || null,
    enabled_modules,
    disabled_operational_areas: cfg.disabled_operational_areas,
    max_units,
    max_users,
    access_mode: commercial.access_mode,
    commercial_restriction: commercial.commercial_restriction,
    access_grant_origin: commercial.access_grant_origin,
  };
}

export async function toSessionSubscriptionPayloadAsync(
  sub: ClinicHubSubscriptionRow | null,
): Promise<HubSubscriptionSessionPayload | null> {
  if (!sub) return null;
  const plan = sub.hub_platform_plans;
  const cfg = resolvePlanConfig(sub);
  const fromSnap = await loadCurrentContractSnapshotModules(sub.current_contract_snapshot_id);
  const enabled_modules =
    fromSnap?.enabled_modules?.length
      ? fromSnap.enabled_modules
      : normalizeModules(sub.enabled_modules);
  const max_units =
    fromSnap?.max_units != null
      ? fromSnap.max_units
      : sub.is_beta
        ? null
        : (plan?.max_units ?? null);
  const max_users =
    fromSnap?.max_users != null
      ? fromSnap.max_users
      : sub.is_beta
        ? null
        : (plan?.max_users ?? null);
  const commercial = computeCommercialAccess(sub);
  const conditions = (sub.access_grant_conditions || {}) as Record<string, unknown>;
  const notice = subscriptionUserFacingNotice({
    status: sub.status,
    access_mode: commercial.access_mode,
    founder_program_member: isFounderProgramMember(sub),
    beta_free_until: sub.beta_free_until,
    current_period_end: sub.current_period_end,
    renewal_disabled: Boolean(conditions.renewal_disabled || conditions.cancel_at_period_end),
  });
  const [units, capacity] = await Promise.all([
    countClinicUnits(sub.clinic_id),
    getUserCapacitySnapshot(sub.clinic_id),
  ]);
  const effectiveMaxUsers = capacity.max_users != null ? capacity.max_users : max_users;
  const users = capacity.active_seats;
  return {
    status: sub.status,
    is_beta: sub.is_beta,
    founder_program_member: isFounderProgramMember(sub),
    base_plan_slug: fromSnap?.plan_slug || plan?.slug || null,
    enabled_modules,
    beta_free_until: sub.beta_free_until,
    disabled_operational_areas: cfg.disabled_operational_areas,
    max_units,
    max_users: effectiveMaxUsers,
    usage: { units, users },
    capacity_users: {
      active_seats: capacity.active_seats,
      reserved_seats: capacity.reserved_seats,
      consumed_seats: capacity.consumed_seats,
      available_seats: capacity.available_seats,
      exceeded: capacity.exceeded,
    },
    limits_exceeded: {
      units: max_units != null && units > max_units,
      users:
        effectiveMaxUsers != null &&
        (capacity.exceeded || capacity.consumed_seats > effectiveMaxUsers),
    },
    access_mode: commercial.access_mode,
    plan_config: cfg,
    access_grant_origin: commercial.access_grant_origin,
    commercial_restriction: commercial.commercial_restriction,
    notice_code: notice?.code ?? null,
  };
}

/** @deprecated Prefer toSessionSubscriptionPayloadAsync for usage counts. */
export function toSessionSubscriptionPayload(
  sub: ClinicHubSubscriptionRow | null,
): Omit<HubSubscriptionSessionPayload, 'usage' | 'limits_exceeded'> & {
  usage?: { units: number; users: number };
  limits_exceeded?: { units: boolean; users: boolean };
} | null {
  if (!sub) return null;
  const plan = sub.hub_platform_plans;
  const cfg = resolvePlanConfig(sub);
  return {
    status: sub.status,
    is_beta: sub.is_beta,
    founder_program_member: isFounderProgramMember(sub),
    base_plan_slug: plan?.slug ?? null,
    enabled_modules: normalizeModules(sub.enabled_modules),
    beta_free_until: sub.beta_free_until,
    disabled_operational_areas: cfg.disabled_operational_areas,
    max_units: sub.is_beta ? null : (plan?.max_units ?? null),
    max_users: sub.is_beta ? null : (plan?.max_users ?? null),
    access_mode: computeAccessMode(sub),
    plan_config: cfg,
  };
}

function mapPublicPlan(row: Record<string, unknown>): HubPlatformPlanPublic {
  const slug = String(row.slug || '');
  return {
    slug,
    name: String(row.name || ''),
    description: (row.description as string | null) ?? null,
    max_units: (row.max_units as number | null) ?? null,
    max_users: (row.max_users as number | null) ?? null,
    monthly_price_cents: (row.monthly_price_cents as number | null) ?? null,
    sort_order: Number(row.sort_order || 0),
    plan_config: parsePlanConfig(slug, row.plan_config),
  };
}

export async function listPaidLaunchPlans(): Promise<HubPlatformPlanPublic[]> {
  let { data, error } = await supabaseAdmin
    .from('hub_platform_plans')
    .select('slug, name, description, max_units, max_users, monthly_price_cents, sort_order, plan_config')
    .eq('active', true)
    .eq('is_public', true)
    .neq('slug', BETA_PLAN_SLUG)
    .not('monthly_price_cents', 'is', null)
    .order('sort_order', { ascending: true });

  if (error && missingPlanConfigColumn(error)) {
    const legacy = await supabaseAdmin
      .from('hub_platform_plans')
      .select('slug, name, description, max_units, max_users, monthly_price_cents, sort_order')
      .eq('active', true)
      .eq('is_public', true)
      .neq('slug', BETA_PLAN_SLUG)
      .not('monthly_price_cents', 'is', null)
      .order('sort_order', { ascending: true });
    data = legacy.data as typeof data;
    error = legacy.error;
  }

  if (error) {
    console.error('[hubSubscription] listPaidLaunchPlans', error);
    throw error;
  }
  const fromDb = (data || []).map((r) => mapPublicPlan(r as Record<string, unknown>));
  return mergePaidLaunchCatalog(fromDb).map((p) => ({
    slug: p.slug,
    name: p.name,
    description: p.description,
    max_units: p.max_units,
    max_users: p.max_users,
    monthly_price_cents: p.monthly_price_cents,
    sort_order: p.sort_order,
    plan_config: parsePlanConfig(p.slug, p.plan_config),
  }));
}

export async function listPublicPlansAndModules(): Promise<{
  mode: 'beta_only' | 'catalog';
  plans: HubPlatformPlanPublic[];
  modules: HubPlatformModulePublic[];
  paid_plans: HubPlatformPlanPublic[];
}> {
  const mode = getHubSubscriptionMode();

  const selectCols =
    'slug, name, description, max_units, max_users, monthly_price_cents, sort_order, plan_config';

  let plansQuery = supabaseAdmin
    .from('hub_platform_plans')
    .select(selectCols)
    .eq('active', true)
    .order('sort_order', { ascending: true });

  if (mode === 'beta_only') {
    plansQuery = plansQuery.eq('slug', BETA_PLAN_SLUG);
  } else {
    plansQuery = plansQuery.eq('is_public', true).neq('slug', BETA_PLAN_SLUG);
  }

  let plansRows: Record<string, unknown>[] | null = null;
  let plansError: { message?: string } | null = null;
  {
    const first = await plansQuery;
    plansError = first.error;
    plansRows = (first.data as Record<string, unknown>[] | null) ?? null;
    if (plansError && missingPlanConfigColumn(plansError)) {
      let legacyQ = supabaseAdmin
        .from('hub_platform_plans')
        .select('slug, name, description, max_units, max_users, monthly_price_cents, sort_order')
        .eq('active', true)
        .order('sort_order', { ascending: true });
      if (mode === 'beta_only') legacyQ = legacyQ.eq('slug', BETA_PLAN_SLUG);
      else legacyQ = legacyQ.eq('is_public', true).neq('slug', BETA_PLAN_SLUG);
      const legacy = await legacyQ;
      plansError = legacy.error;
      plansRows = (legacy.data as Record<string, unknown>[] | null) ?? null;
    }
  }

  const [{ data: modules, error: modulesError }, paidPlans] = await Promise.all([
    mode === 'beta_only'
      ? Promise.resolve({ data: [] as HubPlatformModulePublic[], error: null })
      : supabaseAdmin
          .from('hub_platform_modules')
          .select('slug, name, description, monthly_price_cents, maps_to_entitlement, sort_order')
          .eq('active', true)
          .order('sort_order', { ascending: true }),
    listPaidLaunchPlans(),
  ]);

  if (plansError) {
    console.error('[hubSubscription] listPublicPlans', plansError);
    throw plansError;
  }
  if (modulesError) {
    console.error('[hubSubscription] listPublicModules', modulesError);
    throw modulesError;
  }

  return {
    mode,
    plans: (plansRows || []).map((r) => mapPublicPlan(r)),
    modules: (modules || []) as HubPlatformModulePublic[],
    paid_plans: paidPlans,
  };
}

type PaidPlanRow = {
  id: string;
  slug: string;
  name: string;
  monthly_price_cents: number | null;
  active: boolean;
};

async function getPaidPlanBySlug(slug: string): Promise<PaidPlanRow> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_plans')
    .select('id, slug, name, monthly_price_cents, active')
    .eq('slug', slug)
    .maybeSingle();
  if (error) throw error;
  const plan = data as PaidPlanRow | null;
  if (!plan || !plan.active || plan.slug === BETA_PLAN_SLUG || plan.monthly_price_cents == null) {
    throw new HubPlanError('Plano indisponível para assinatura.');
  }
  return plan;
}

export function chargeAmountCents(
  planCents: number,
  overrideCents: number | null | undefined,
): number {
  if (overrideCents != null && overrideCents >= 0) return overrideCents;
  return planCents;
}

/** Benefícios de proposta aceita ainda vigentes (inclui em encerramento com período pago). */
function negotiatedBenefitsStillActive(sub: {
  status?: string | null;
  current_period_end?: string | null;
}): boolean {
  const st = String(sub.status || '');
  if (['active', 'past_due', 'pending_payment', 'trialing', 'beta'].includes(st)) return true;
  if (st === 'canceled' && sub.current_period_end) {
    const t = new Date(sub.current_period_end).getTime();
    return !Number.isNaN(t) && t > Date.now();
  }
  return false;
}

/**
 * Override/preço negociado só vale para o plano ao qual foi amarrado.
 * Evita aplicar valor de proposta Fundador a qualquer SKU no checkout.
 * Após vigência encerrada, não reutiliza desconto/cortesia automaticamente.
 */
export function overrideCentsForPlanSlug(
  planSlug: string,
  sub: Pick<
    ClinicHubSubscriptionRow,
    | 'override_monthly_cents'
    | 'access_grant_conditions'
    | 'hub_platform_plans'
    | 'status'
    | 'current_period_end'
  >,
): number | null {
  const override = sub.override_monthly_cents;
  if (override == null || override < 0) return null;
  const conditions = sub.access_grant_conditions || {};
  const negotiatedSlug =
    typeof conditions.negotiated_plan_slug === 'string'
      ? conditions.negotiated_plan_slug.trim()
      : '';
  if (conditions.accepted_proposal_id || negotiatedSlug) {
    if (!negotiatedBenefitsStillActive(sub)) return null;
    if (!negotiatedSlug || negotiatedSlug !== planSlug) return null;
    return override;
  }
  const baseSlug = sub.hub_platform_plans?.slug || null;
  if (baseSlug && baseSlug !== planSlug) return null;
  return override;
}

export type NegotiatedComposition = {
  applies: boolean;
  enabledModules: string[] | null;
  maxUsers: number | null;
  maxUnits: number | null;
  preserveFounder: boolean;
  acceptedProposalId: string | null;
  specialConditions: Record<string, unknown>;
};

/**
 * Composição negociada vigente para um plan_slug (pós-aceite).
 * Fonte: access_grant_conditions + enabled_modules da assinatura — não o catálogo.
 */
export function negotiatedCompositionForPlanSlug(
  planSlug: string,
  sub: Pick<
    ClinicHubSubscriptionRow,
    | 'enabled_modules'
    | 'access_grant_conditions'
    | 'is_beta'
    | 'access_grant_origin'
    | 'status'
    | 'current_period_end'
  >,
): NegotiatedComposition {
  const conditions = (sub.access_grant_conditions || {}) as Record<string, unknown>;
  const negotiatedSlug =
    typeof conditions.negotiated_plan_slug === 'string'
      ? conditions.negotiated_plan_slug.trim()
      : '';
  const acceptedRaw = conditions.accepted_proposal_id;
  const acceptedProposalId =
    typeof acceptedRaw === 'string'
      ? acceptedRaw
      : acceptedRaw != null
        ? String(acceptedRaw)
        : null;
  if (
    !acceptedProposalId ||
    !negotiatedSlug ||
    negotiatedSlug !== planSlug ||
    !negotiatedBenefitsStillActive(sub)
  ) {
    return {
      applies: false,
      enabledModules: null,
      maxUsers: null,
      maxUnits: null,
      preserveFounder: isFounderProgramMember(sub),
      acceptedProposalId: null,
      specialConditions: {},
    };
  }
  const maxUsersRaw =
    conditions.capacity_max_users != null ? Number(conditions.capacity_max_users) : NaN;
  const maxUnitsRaw =
    conditions.capacity_max_units != null ? Number(conditions.capacity_max_units) : NaN;
  const maxUsers = Number.isFinite(maxUsersRaw) ? maxUsersRaw : null;
  const maxUnits = Number.isFinite(maxUnitsRaw) ? maxUnitsRaw : null;
  const enabledModules =
    Array.isArray(sub.enabled_modules) && sub.enabled_modules.length > 0
      ? sub.enabled_modules.map(String)
      : null;
  const preserveFounder = isFounderProgramMember(sub);
  return {
    applies: true,
    enabledModules,
    maxUsers,
    maxUnits,
    preserveFounder,
    acceptedProposalId,
    specialConditions: {
      source: 'commercial_proposal',
      proposal_id: acceptedProposalId,
      benefits_locked_to_proposal: true,
      capacity_max_users: maxUsers,
      capacity_max_units: maxUnits,
      extension_placeholders: conditions.extension_placeholders ?? null,
      proposal_items: conditions.proposal_items ?? null,
      negotiated_plan_slug: negotiatedSlug,
      negotiated_plan_cents: conditions.negotiated_plan_cents ?? null,
    },
  };
}

export function chargeAmountCentsForSubscription(
  planSlug: string,
  planCents: number,
  sub: Pick<
    ClinicHubSubscriptionRow,
    | 'override_monthly_cents'
    | 'access_grant_conditions'
    | 'hub_platform_plans'
    | 'status'
    | 'current_period_end'
  >,
): number {
  return chargeAmountCents(planCents, overrideCentsForPlanSlug(planSlug, sub));
}

/** Clínica nova escolhe um plano pago: fica pendente até o Mercado Pago autorizar. */
export async function createPendingPlanSubscription(
  clinicId: string,
  planSlug: string,
): Promise<ClinicHubSubscriptionRow> {
  const existing = await getClinicSubscription(clinicId);
  if (existing) return existing;

  const plan = await getPaidPlanBySlug(planSlug);
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .insert({
      clinic_id: clinicId,
      base_plan_id: plan.id,
      status: 'pending_payment',
      is_beta: false,
      beta_notes: `Aguardando Mercado Pago — ${plan.name}`,
      enabled_modules: defaultModulesForPlanSlug(plan.slug),
      started_at: now,
      created_at: now,
      updated_at: now,
    })
    .select(SUBSCRIPTION_SELECT)
    .single();

  if (error) {
    if (error.code === '23505') {
      const again = await getClinicSubscription(clinicId);
      if (again) return again;
    }
    console.error('[hubSubscription] createPendingPlanSubscription', error);
    throw error;
  }
  return mapSubscriptionRow(data as Record<string, unknown>);
}

/**
 * Aponta a assinatura para o plano escolhido e devolve o valor em centavos.
 * Plano beta/ativo só troca de verdade quando o pagamento for autorizado.
 * Fase 1A: NÃO zera mp_preapproval_id (preserva vínculo/histórico; ver hubPlatformCheckout).
 */
export async function stagePlanCheckout(
  clinicId: string,
  planSlug: string,
): Promise<{ planName: string; amountCents: number; payerReady: ClinicHubSubscriptionRow }> {
  const plan = await getPaidPlanBySlug(planSlug);
  let sub = await getClinicSubscription(clinicId);
  if (!sub) {
    sub = await createPendingPlanSubscription(clinicId, planSlug);
  }

  const switchingLive = sub.status === 'beta' || sub.status === 'active' || sub.status === 'trialing';
  const now = new Date().toISOString();
  const updates: Record<string, unknown> = {
    updated_at: now,
  };
  if (switchingLive) {
    // Contrato vigente preservado; plano alvo só em pending_plan_id.
    updates.pending_plan_id = plan.id;
  } else {
    updates.base_plan_id = plan.id;
    updates.pending_plan_id = null;
    updates.status = 'pending_payment';
    updates.is_beta = false;
    updates.enabled_modules = defaultModulesForPlanSlug(plan.slug);
  }

  const { error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update(updates)
    .eq('clinic_id', clinicId);
  if (error) {
    console.error('[hubSubscription] stagePlanCheckout', error);
    throw error;
  }

  const amountCents = chargeAmountCentsForSubscription(
    plan.slug,
    plan.monthly_price_cents!,
    sub,
  );
  return { planName: plan.name, amountCents, payerReady: sub };
}

export async function savePreapprovalId(clinicId: string, preapprovalId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update({ mp_preapproval_id: preapprovalId, updated_at: new Date().toISOString() })
    .eq('clinic_id', clinicId);
  if (error) throw error;
}

function addOneMonth(from: Date): string {
  const d = new Date(from.getTime());
  d.setMonth(d.getMonth() + 1);
  return d.toISOString();
}

async function planSlugById(planId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_plans')
    .select('slug')
    .eq('id', planId)
    .maybeSingle();
  if (error) throw error;
  return (data as { slug?: string } | null)?.slug ?? null;
}

/** Aplica o estado vindo do Mercado Pago (webhook ou consulta na volta do checkout). */
export async function applyMercadoPagoPreapproval(input: {
  preapprovalId: string;
  status: string;
  externalReference: string | null;
  nextPaymentDate: string | null;
}): Promise<void> {
  const { data: byMp, error: mpErr } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .select('id, clinic_id, status, mp_preapproval_id, pending_plan_id, base_plan_id')
    .eq('mp_preapproval_id', input.preapprovalId)
    .maybeSingle();
  if (mpErr) throw mpErr;

  let row = byMp as {
    id: string;
    clinic_id: string;
    status: HubSubscriptionStatus;
    mp_preapproval_id: string | null;
    pending_plan_id: string | null;
    base_plan_id: string;
  } | null;

  if (!row && input.externalReference) {
    // Fase 1A: external_reference pode ser hub_sub_intent_* (não clinic_id).
    let clinicIdFromRef: string | null = null;
    try {
      const { resolveClinicIdFromExternalReference } = await import('./hubPlatformCheckout.js');
      clinicIdFromRef = await resolveClinicIdFromExternalReference(input.externalReference);
    } catch {
      clinicIdFromRef = null;
    }
    const clinicKey =
      clinicIdFromRef ||
      (/^[0-9a-f-]{36}$/i.test(String(input.externalReference).trim())
        ? String(input.externalReference).trim()
        : null);
    if (clinicKey) {
      const { data: byClinic, error: clinicErr } = await supabaseAdmin
        .from('clinic_hub_subscriptions')
        .select('id, clinic_id, status, mp_preapproval_id, pending_plan_id, base_plan_id')
        .eq('clinic_id', clinicKey)
        .maybeSingle();
      if (clinicErr) throw clinicErr;
      row = (byClinic as typeof row) ?? null;
    }
  }
  if (!row) return;
  if (row.mp_preapproval_id && row.mp_preapproval_id !== input.preapprovalId) return;

  const now = new Date().toISOString();
  const mpStatus = input.status.toLowerCase();

  if (mpStatus === 'authorized') {
    // Preferir plano do checkout intent (fonte imutável) sobre pending_plan_id mutável.
    let nextPlanId = row.pending_plan_id || row.base_plan_id;
    let modulesFromIntent: string[] | null = null;
    if (input.externalReference) {
      const { data: intentRow } = await supabaseAdmin
        .from('hub_platform_checkout_intents')
        .select('plan_id, entitlements_snapshot')
        .eq('external_reference', input.externalReference)
        .maybeSingle();
      if (intentRow?.plan_id) {
        nextPlanId = String(intentRow.plan_id);
        const snap = intentRow.entitlements_snapshot as { enabled_modules?: string[] } | null;
        if (Array.isArray(snap?.enabled_modules) && snap!.enabled_modules!.length) {
          modulesFromIntent = snap!.enabled_modules!.map(String);
        }
      }
    }
    const slug = await planSlugById(nextPlanId);
    const { data: prior } = await supabaseAdmin
      .from('clinic_hub_subscriptions')
      .select(
        'status, current_period_end, is_beta, enabled_modules, access_grant_origin, access_grant_reason, access_grant_conditions, pending_contract_snapshot_id, override_monthly_cents',
      )
      .eq('id', row.id)
      .maybeSingle();

    const priorConditions =
      (prior?.access_grant_conditions as Record<string, unknown> | null) ?? null;
    const priorComposition = negotiatedCompositionForPlanSlug(slug || '', {
      enabled_modules: Array.isArray(prior?.enabled_modules)
        ? (prior!.enabled_modules as string[])
        : [],
      access_grant_conditions: priorConditions,
      is_beta: Boolean(prior?.is_beta),
      access_grant_origin: (prior?.access_grant_origin as ClinicHubSubscriptionRow['access_grant_origin']) ?? null,
      status: ((prior?.status as ClinicHubSubscriptionRow['status'] | null) ??
        row.status) as ClinicHubSubscriptionRow['status'],
      current_period_end:
        typeof prior?.current_period_end === 'string' ? prior.current_period_end : null,
    });
    const keepFounder =
      priorComposition.preserveFounder ||
      Boolean(prior?.is_beta) ||
      prior?.access_grant_origin === 'founder_beta';
    const founderMember =
      keepFounder ||
      isFounderProgramMember({
        is_beta: prior?.is_beta,
        status: row.status,
        access_grant_origin: prior?.access_grant_origin as string | null,
        access_grant_conditions: priorConditions,
      });

    // Promove intent_quote → contracted via INSERT (append-only), não UPDATE do snapshot.
    let contractedSnapshotId: string | null = null;
    let contractedModules: string[] | null = null;
    const pendingId = prior?.pending_contract_snapshot_id
      ? String(prior.pending_contract_snapshot_id)
      : null;
    if (pendingId) {
      const { data: quoteRow } = await supabaseAdmin
        .from('hub_platform_contract_snapshots')
        .select('*')
        .eq('id', pendingId)
        .maybeSingle();
      if (quoteRow && String(quoteRow.lifecycle_role) === 'intent_quote') {
        const quoteModules = Array.isArray(quoteRow.enabled_modules)
          ? (quoteRow.enabled_modules as string[])
          : null;
        const resolvedModules =
          (quoteModules && quoteModules.length > 0 ? quoteModules : null) ||
          modulesFromIntent ||
          priorComposition.enabledModules ||
          (Array.isArray(prior?.enabled_modules)
            ? (prior!.enabled_modules as string[])
            : null) ||
          defaultModulesForPlanSlug(slug);
        contractedModules = resolvedModules;
        const quoteMaxUsers =
          quoteRow.max_users != null ? Number(quoteRow.max_users) : null;
        const quoteMaxUnits =
          quoteRow.max_units != null ? Number(quoteRow.max_units) : null;
        contractedSnapshotId = await insertContractSnapshot(
          draftContractedFromIntent({
            quote: {
              clinicId: row.clinic_id,
              subscriptionId: row.id,
              planId: String(quoteRow.plan_id || nextPlanId),
              planSlug: String(quoteRow.plan_slug || slug || ''),
              planName: String(quoteRow.plan_name || ''),
              amountCents:
                quoteRow.amount_cents != null ? Number(quoteRow.amount_cents) : null,
              priceProvenance: (quoteRow.price_provenance as never) || 'provider_confirmed',
              priceVerificationStatus: 'verified',
              catalogHintCents:
                quoteRow.catalog_hint_cents != null
                  ? Number(quoteRow.catalog_hint_cents)
                  : null,
              currency: 'BRL',
              billingPeriod: 'month',
              enabledModules: resolvedModules,
              planConfig: (quoteRow.plan_config as Record<string, unknown>) || null,
              maxUnits: quoteMaxUnits ?? priorComposition.maxUnits,
              maxUsers: quoteMaxUsers ?? priorComposition.maxUsers,
              specialConditions: {
                ...((quoteRow.special_conditions as Record<string, unknown>) || {}),
                ...(priorComposition.applies ? priorComposition.specialConditions : {}),
                payment_confirmed: true,
              },
              accessGrantOrigin: priorComposition.applies
                ? 'special_contract'
                : 'paid_contract',
              revenueEligible: false,
              checkoutIntentId: quoteRow.checkout_intent_id
                ? String(quoteRow.checkout_intent_id)
                : null,
              mpPreapprovalId: null,
              lifecycleRole: 'intent_quote',
              source: 'checkout_intent',
              legacyReview: false,
            },
            mpPreapprovalId: input.preapprovalId,
            previousSnapshotId: pendingId,
          }),
        );
      }
    }

    const resolvedEnabled =
      contractedModules ||
      modulesFromIntent ||
      priorComposition.enabledModules ||
      (Array.isArray(prior?.enabled_modules)
        ? (prior!.enabled_modules as string[])
        : null) ||
      defaultModulesForPlanSlug(slug);

    // Pago: is_beta deixa de bypassar limites; participação Fundador permanece na flag.
    const { error } = await supabaseAdmin
      .from('clinic_hub_subscriptions')
      .update({
        status: 'active',
        is_beta: false,
        base_plan_id: nextPlanId,
        pending_plan_id: null,
        mp_preapproval_id: input.preapprovalId,
        current_period_end: input.nextPaymentDate || addOneMonth(new Date()),
        enabled_modules: resolvedEnabled,
        canceled_at: null,
        access_grant_origin: priorComposition.applies
          ? 'special_contract'
          : 'paid_contract',
        access_grant_reason: 'Ativação via cobrança Mercado Pago aprovada',
        access_grant_granted_at: now,
        access_grant_actor_user_id: null,
        access_grant_conditions: withFounderProgramMember(
          appendAccessOriginHistory(
            {
              ...(priorConditions || {}),
              ...(priorComposition.applies
                ? {
                    capacity_max_users: priorComposition.maxUsers,
                    capacity_max_units: priorComposition.maxUnits,
                    benefits_locked_to_proposal: true,
                  }
                : {}),
              revenue_started: true,
            },
            {
              origin: (prior?.access_grant_origin as string | null) ?? row.status,
              reason: (prior?.access_grant_reason as string | null) ?? null,
              at: now,
            },
          ),
          founderMember,
        ),
        ...(contractedSnapshotId
          ? {
              current_contract_snapshot_id: contractedSnapshotId,
              pending_contract_snapshot_id: null,
            }
          : {}),
        updated_at: now,
      })
      .eq('id', row.id);
    if (error) throw error;
    return;
  }

  if (mpStatus === 'cancelled' || mpStatus === 'canceled') {
    // Não reabrir nem degradar para pending_payment. Período pago permanece até current_period_end.
    if (row.status === 'active' || row.status === 'past_due' || row.status === 'pending_payment') {
      const { data: full } = await supabaseAdmin
        .from('clinic_hub_subscriptions')
        .select(
          'is_beta, status, canceled_at, access_grant_origin, access_grant_conditions, current_period_end',
        )
        .eq('id', row.id)
        .maybeSingle();
      const conditions = (full?.access_grant_conditions || {}) as Record<string, unknown>;
      const voluntary = Boolean(conditions.cancel_requested_at || conditions.canceled_by_user_id);
      const { error } = await supabaseAdmin
        .from('clinic_hub_subscriptions')
        .update({
          status: 'canceled',
          canceled_at:
            (typeof conditions.cancel_requested_at === 'string' && conditions.cancel_requested_at) ||
            (full?.canceled_at as string | null) ||
            now,
          updated_at: now,
          access_grant_conditions: withFounderProgramMember(
            {
              ...conditions,
              renewal_disabled: true,
              cancel_at_period_end: true,
              mp_preapproval_cancel_confirmed: true,
              ...(voluntary
                ? {}
                : {
                    cancel_requested_at: conditions.cancel_requested_at || now,
                    cancel_reason:
                      conditions.cancel_reason || 'mercado_pago_preapproval_cancelled',
                  }),
            },
            isFounderProgramMember({
              is_beta: full?.is_beta,
              status: full?.status as string | undefined,
              access_grant_origin: full?.access_grant_origin as string | null,
              access_grant_conditions: conditions,
            }),
          ),
        })
        .eq('id', row.id);
      if (error) throw error;
    }
    return;
  }

  if (mpStatus === 'paused' && row.status === 'active') {
    const { error } = await supabaseAdmin
      .from('clinic_hub_subscriptions')
      .update({ status: 'past_due', updated_at: now })
      .eq('id', row.id);
    if (error) throw error;
  }
}

export type PatchClinicSubscriptionInput = {
  is_beta?: boolean;
  /** Marca persistente do Programa Fundadores (legado). Independente de is_beta. */
  founder_program_member?: boolean;
  beta_free_until?: string | null;
  beta_discount_percent?: number | null;
  override_monthly_cents?: number | null;
  beta_notes?: string | null;
  enabled_modules?: string[];
  /** Não use status=active para cortesia — use grantAdminCommercialAccess. */
  status?: Exclude<HubSubscriptionStatus, 'active'> | 'past_due' | 'canceled' | 'pending_payment' | 'suspended' | 'beta' | 'trialing';
};

export async function patchClinicSubscription(
  clinicId: string,
  patch: PatchClinicSubscriptionInput,
): Promise<ClinicHubSubscriptionRow> {
  let sub = await getClinicSubscription(clinicId);
  if (!sub) {
    sub = await createBetaSubscription(clinicId, { notes: 'Criada via admin' });
  }

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (patch.is_beta !== undefined) {
    updates.is_beta = patch.is_beta;
    if (patch.is_beta && patch.status === undefined) {
      updates.status = 'beta';
      updates.access_grant_origin = 'founder_beta';
      updates.access_grant_granted_at = new Date().toISOString();
    }
  }
  if (patch.founder_program_member !== undefined || patch.is_beta === true) {
    const base = {
      ...((sub.access_grant_conditions as Record<string, unknown> | null) || {}),
    };
    if (patch.founder_program_member === false) {
      delete base.founder_program_member;
      updates.access_grant_conditions = base;
    } else if (patch.founder_program_member === true || patch.is_beta === true) {
      updates.access_grant_conditions = withFounderProgramMember(base, true);
    }
  }
  if (patch.beta_free_until !== undefined) updates.beta_free_until = patch.beta_free_until;
  if (patch.beta_discount_percent !== undefined) {
    updates.beta_discount_percent = patch.beta_discount_percent;
  }
  if (patch.override_monthly_cents !== undefined) {
    updates.override_monthly_cents = patch.override_monthly_cents;
  }
  if (patch.beta_notes !== undefined) updates.beta_notes = patch.beta_notes;
  if (patch.enabled_modules !== undefined) {
    updates.enabled_modules = normalizeModules(patch.enabled_modules);
  }
  if (patch.status !== undefined) {
    if (patch.status === ('active' as HubSubscriptionStatus)) {
      throw new HubPlanError(
        'Não use status=active para conceder acesso. Use a concessão administrativa (cortesia/contrato especial) ou aguarde cobrança aprovada.',
      );
    }
    updates.status = patch.status;
  }

  const { data, error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update(updates)
    .eq('clinic_id', clinicId)
    .select(LEGACY_SUBSCRIPTION_SELECT)
    .single();

  if (error) {
    console.error('[hubSubscription] patchClinicSubscription', error);
    throw error;
  }

  return mapSubscriptionRow(data as Record<string, unknown>);
}

/**
 * Concede acesso comercial SEM pagamento.
 * Não cria hub_platform_billing_payments, não marca period_applied, não simula receita.
 */
export async function grantAdminCommercialAccess(input: {
  clinicId: string;
  actorUserId: string;
  origin: 'admin_courtesy' | 'special_contract' | 'founder_beta' | 'trial';
  reason: string;
  expiresAt?: string | null;
  conditions?: Record<string, unknown>;
  enabledModules?: string[];
}): Promise<ClinicHubSubscriptionRow> {
  let sub = await getClinicSubscription(input.clinicId);
  if (!sub) {
    sub = await createBetaSubscription(input.clinicId, { notes: 'Criada via concessão admin' });
  }

  const now = new Date().toISOString();
  const status: HubSubscriptionStatus =
    input.origin === 'founder_beta'
      ? 'beta'
      : input.origin === 'trial'
        ? 'trialing'
        : 'trialing'; // cortesia/especial: trialing = acesso sem status active pago

  const founderMember =
    input.origin === 'founder_beta' || isFounderProgramMember(sub);
  const updates: Record<string, unknown> = {
    status,
    is_beta: input.origin === 'founder_beta',
    access_grant_origin: input.origin,
    access_grant_reason: input.reason.slice(0, 2000),
    access_grant_actor_user_id: input.actorUserId,
    access_grant_expires_at: input.expiresAt ?? null,
    access_grant_conditions: withFounderProgramMember(
      {
        ...appendAccessOriginHistory(sub.access_grant_conditions, {
          origin: sub.access_grant_origin ?? sub.status,
          reason: sub.access_grant_reason,
          at: now,
        }),
        ...(input.conditions || {}),
        revenue_eligible: false,
        simulated_payment: false,
      },
      founderMember,
    ),
    access_grant_granted_at: now,
    canceled_at: null,
    updated_at: now,
  };
  if (input.enabledModules) {
    updates.enabled_modules = normalizeModules(input.enabledModules);
  }

  const { data, error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update(updates)
    .eq('clinic_id', input.clinicId)
    .select(SUBSCRIPTION_SELECT)
    .single();

  if (error) {
    // Fallback se colunas de grant ainda não existem no ambiente.
    if (missingMercadoPagoColumns(error)) {
      const legacy = await supabaseAdmin
        .from('clinic_hub_subscriptions')
        .update({
          status,
          is_beta: input.origin === 'founder_beta',
          beta_notes: `[${input.origin}] ${input.reason}`.slice(0, 2000),
          canceled_at: null,
          updated_at: now,
        })
        .eq('clinic_id', input.clinicId)
        .select(LEGACY_SUBSCRIPTION_SELECT)
        .single();
      if (legacy.error) throw legacy.error;
      return mapSubscriptionRow(legacy.data as Record<string, unknown>);
    }
    throw error;
  }

  await supabaseAdmin.from('hub_platform_billing_events').insert({
    clinic_id: input.clinicId,
    subscription_id: sub.id,
    event_type: 'admin_access_grant',
    details_sanitized: {
      origin: input.origin,
      reason: input.reason.slice(0, 500),
      expires_at: input.expiresAt ?? null,
      revenue_eligible: false,
    },
    actor_type: 'admin',
    correlation_id: `admin_grant:${input.clinicId}:${now}`,
    from_state: sub.status,
    to_state: status,
  });

  return mapSubscriptionRow(data as Record<string, unknown>);
}

async function resolveEssencialPlanId(): Promise<string> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_plans')
    .select('id')
    .eq('slug', ESSENCIAL_PLAN_SLUG)
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) {
    throw new HubPlanError('Plano Essencial (solo) não encontrado no catálogo.');
  }
  return String(data.id);
}

function alreadyConsumedTrial(sub: ClinicHubSubscriptionRow): boolean {
  if (sub.access_grant_origin === 'trial') return true;
  const hist = sub.access_grant_conditions?.origin_history;
  if (Array.isArray(hist)) {
    return hist.some((h) => h && typeof h === 'object' && (h as { origin?: string }).origin === 'trial');
  }
  const flag = sub.access_grant_conditions?.trial_consumed;
  return flag === true;
}

/** Clínicas em HUB_BILLING_HOMOLOG_CLINIC_IDS (CSV) — exceções restritas de homologação. */
export function isBillingHomologClinic(clinicId: string): boolean {
  const ids = String(process.env.HUB_BILLING_HOMOLOG_CLINIC_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.includes(clinicId);
}

/** Elegibilidade de trial self-serve (espelha regras de startClinicTrial, sem efeitos). */
export function canStartClinicTrial(
  sub: ClinicHubSubscriptionRow | null,
  clinicId: string,
): boolean {
  if (!sub) return true;
  if (sub.status === 'active' || sub.status === 'past_due') return false;
  if (sub.status === 'trialing' && sub.access_grant_origin === 'trial') return false;
  if (alreadyConsumedTrial(sub)) return false;
  // Gratuidade Fundador/beta ativa: trial paralelo só em clínicas de homologação.
  const gratisFounder = Boolean(sub.is_beta || sub.status === 'beta');
  if (gratisFounder && !isBillingHomologClinic(clinicId)) return false;
  return true;
}

/**
 * Trial self-serve (CADMIN): 30 dias, Essencial-equivalente, sem cartão.
 * Um trial por estabelecimento elegível. Sem conversão automática.
 */
export async function startClinicTrial(input: {
  clinicId: string;
  actorUserId: string;
  termsAcceptance?: {
    terms_of_service_version: string;
    terms_of_service_accepted_at: string;
    terms_of_service_accepted_by_user_id: string;
  };
}): Promise<ClinicHubSubscriptionRow> {
  let sub = await getClinicSubscription(input.clinicId);
  if (!sub) {
    sub = await createPendingPlanSubscription(input.clinicId, ESSENCIAL_PLAN_SLUG);
  }

  if (sub.status === 'active' || sub.status === 'past_due') {
    throw new HubPlanError('Estabelecimento com assinatura paga não pode iniciar trial.');
  }
  if (sub.status === 'trialing' && sub.access_grant_origin === 'trial') {
    throw new HubPlanError('Já existe um trial ativo para este estabelecimento.');
  }
  if (alreadyConsumedTrial(sub)) {
    throw new HubPlanError('Este estabelecimento já utilizou o período de avaliação.');
  }
  // Fundador ativo: não inicia trial paralelo (benefício distinto),
  // exceto clínicas listadas em HUB_BILLING_HOMOLOG_CLINIC_IDS (homologação restrita).
  if ((sub.is_beta || sub.status === 'beta') && !isBillingHomologClinic(input.clinicId)) {
    throw new HubPlanError('Parceiro Fundador não inicia trial — use a proposta comercial ou o checkout.');
  }

  const essencialPlanId = await resolveEssencialPlanId();
  const expiresAt = trialExpiresAtIso();
  const now = new Date().toISOString();

  const updates: Record<string, unknown> = {
    status: 'trialing',
    is_beta: false,
    base_plan_id: essencialPlanId,
    pending_plan_id: null,
    enabled_modules: [...TRIAL_ESSENCIAL_MODULES],
    access_grant_origin: 'trial',
    access_grant_reason: 'Trial 30 dias — experiência Essencial',
    access_grant_actor_user_id: input.actorUserId,
    access_grant_expires_at: expiresAt,
    access_grant_granted_at: now,
    access_grant_conditions: withFounderProgramMember(
      {
        ...appendAccessOriginHistory(sub.access_grant_conditions, {
          origin: sub.access_grant_origin ?? sub.status,
          reason: sub.access_grant_reason,
          at: now,
        }),
        trial_consumed: true,
        trial_started_at: now,
        trial_ends_at: expiresAt,
        revenue_eligible: false,
        esencial_equivalent: true,
        ...(input.termsAcceptance
          ? {
              trial_terms_accepted: true,
              terms_of_service_accepted: true,
              terms_of_service_version: input.termsAcceptance.terms_of_service_version,
              terms_of_service_accepted_at: input.termsAcceptance.terms_of_service_accepted_at,
              terms_of_service_accepted_by_user_id:
                input.termsAcceptance.terms_of_service_accepted_by_user_id,
            }
          : {}),
      },
      isFounderProgramMember(sub),
    ),
    canceled_at: null,
    updated_at: now,
  };

  const { data, error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update(updates)
    .eq('clinic_id', input.clinicId)
    .select(SUBSCRIPTION_SELECT)
    .single();
  if (error) throw error;

  await supabaseAdmin.from('hub_platform_billing_events').insert({
    clinic_id: input.clinicId,
    subscription_id: sub.id,
    event_type: 'trial_started',
    details_sanitized: {
      expires_at: expiresAt,
      modules: TRIAL_ESSENCIAL_MODULES,
      revenue_eligible: false,
    },
    actor_type: 'clinic',
    correlation_id: `trial:${input.clinicId}:${now}`,
    from_state: sub.status,
    to_state: 'trialing',
  });

  return mapSubscriptionRow(data as Record<string, unknown>);
}

/** Prorrogação administrativa de trial (auditoria obrigatória). */
export async function extendClinicTrial(input: {
  clinicId: string;
  actorUserId: string;
  newExpiresAt: string;
  reason: string;
}): Promise<ClinicHubSubscriptionRow> {
  const sub = await getClinicSubscription(input.clinicId);
  if (!sub || sub.status !== 'trialing' || sub.access_grant_origin !== 'trial') {
    throw new HubPlanError('Só é possível prorrogar um trial ativo.');
  }
  const exp = new Date(input.newExpiresAt).getTime();
  if (Number.isNaN(exp) || exp <= Date.now()) {
    throw new HubPlanError('A nova data de expiração do trial deve ser futura.');
  }
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update({
      access_grant_expires_at: new Date(exp).toISOString(),
      access_grant_conditions: {
        ...(sub.access_grant_conditions || {}),
        trial_extended_at: now,
        trial_extension_reason: input.reason.slice(0, 2000),
        trial_extension_actor: input.actorUserId,
        trial_ends_at: new Date(exp).toISOString(),
      },
      updated_at: now,
    })
    .eq('clinic_id', input.clinicId)
    .select(SUBSCRIPTION_SELECT)
    .single();
  if (error) throw error;

  await supabaseAdmin.from('hub_platform_billing_events').insert({
    clinic_id: input.clinicId,
    subscription_id: sub.id,
    event_type: 'trial_extended',
    details_sanitized: {
      new_expires_at: new Date(exp).toISOString(),
      reason: input.reason.slice(0, 500),
    },
    actor_type: 'admin',
    correlation_id: `trial_ext:${input.clinicId}:${now}`,
    from_state: 'trialing',
    to_state: 'trialing',
  });

  return mapSubscriptionRow(data as Record<string, unknown>);
}

/**
 * Cancelamento CADMIN: encerra recorrência MP se houver; acesso full até current_period_end se período pago.
 * Não restaura beta/trial/gratuidade; não volta a pending_payment; preserva snapshot e Fundador.
 */
export async function cancelClinicSubscription(input: {
  clinicId: string;
  actorUserId: string;
  reason?: string;
}): Promise<ClinicHubSubscriptionRow> {
  const sub = await getClinicSubscription(input.clinicId);
  if (!sub) throw new HubPlanError('Assinatura não encontrada.');
  if (sub.status === 'canceled') {
    throw new HubPlanError('Assinatura já está cancelada.');
  }

  let mpCancelOk = false;
  if (sub.mp_preapproval_id && mercadoPagoConfigured()) {
    try {
      await cancelMercadoPagoPreapproval(sub.mp_preapproval_id);
      mpCancelOk = true;
    } catch (e) {
      console.warn('[hubSubscription] cancel MP', (e as Error).message);
      throw new HubPlanError(
        `Não foi possível cancelar a recorrência no Mercado Pago: ${(e as Error).message}`,
      );
    }
  }

  const now = new Date().toISOString();
  const priorConditions = (sub.access_grant_conditions || {}) as Record<string, unknown>;
  const { data, error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update({
      status: 'canceled',
      canceled_at: now,
      // Mantém snapshot, módulos, override e mp_preapproval_id (auditoria); sem nova recorrência.
      updated_at: now,
      access_grant_conditions: withFounderProgramMember(
        {
          ...priorConditions,
          canceled_by_user_id: input.actorUserId,
          cancel_reason: (input.reason || '').slice(0, 2000) || null,
          cancel_requested_at: now,
          cancel_at_period_end: true,
          renewal_disabled: true,
          mp_preapproval_cancel_requested: Boolean(sub.mp_preapproval_id),
          mp_preapproval_cancel_confirmed: mpCancelOk,
        },
        isFounderProgramMember(sub),
      ),
    })
    .eq('clinic_id', input.clinicId)
    .select(SUBSCRIPTION_SELECT)
    .single();
  if (error) throw error;

  await supabaseAdmin.from('hub_platform_billing_events').insert({
    clinic_id: input.clinicId,
    subscription_id: sub.id,
    event_type: 'subscription_canceled',
    details_sanitized: {
      reason: (input.reason || '').slice(0, 500) || null,
      had_mp: Boolean(sub.mp_preapproval_id),
      mp_cancel_confirmed: mpCancelOk,
      current_period_end: sub.current_period_end ?? null,
      access_until: sub.current_period_end ?? null,
      voluntary: true,
      grace_not_applied: true,
    },
    actor_type: 'clinic',
    correlation_id: `cancel:${input.clinicId}:${now}`,
    from_state: sub.status,
    to_state: 'canceled',
  });

  return mapSubscriptionRow(data as Record<string, unknown>);
}

export function resolveSoloCheckoutModules(primary: SoloPrimaryModule): string[] {
  return entitlementsForSoloPrimary(primary).enabled_modules;
}
