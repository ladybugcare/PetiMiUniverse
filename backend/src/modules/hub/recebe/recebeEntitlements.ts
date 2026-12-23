import { supabaseAdmin } from '../../../config/supabase.js';
import { PlanEntitlementError } from '../../../utils/errors.js';
import { isRecebeFeatureEnabled } from './recebeFeatureFlag.js';

export const RECEBE_MODULE_SLUG = 'recebe' as const;

export type RecebeGrantSource =
  | 'founder_comp'
  | 'promo'
  | 'manual'
  | 'plan_included'
  | 'addon_purchase'
  | 'internal_dev';

export type RecebeGrantStatus = 'active' | 'suspended' | 'canceled';

export type RecebeAddonGrant = {
  id: string;
  clinic_id: string;
  module_slug: string;
  status: RecebeGrantStatus;
  source: RecebeGrantSource;
  starts_at: string;
  ends_at: string | null;
  reason: string | null;
  notes: string | null;
  activated_at: string;
  suspended_at: string | null;
  canceled_at: string | null;
};

export type RecebeDerivedStatus =
  | 'unavailable'
  | 'active_awaiting_config'
  | 'active_configured'
  | 'active_config_error'
  | 'suspended'
  | 'canceled';

function isWithinWindow(grant: RecebeAddonGrant, now = new Date()): boolean {
  const start = new Date(grant.starts_at).getTime();
  if (Number.isFinite(start) && start > now.getTime()) return false;
  if (grant.ends_at) {
    const end = new Date(grant.ends_at).getTime();
    if (Number.isFinite(end) && end <= now.getTime()) return false;
  }
  return true;
}

export async function getRecebeGrant(clinicId: string): Promise<RecebeAddonGrant | null> {
  const { data, error } = await supabaseAdmin
    .from('clinic_hub_addon_entitlements')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('module_slug', RECEBE_MODULE_SLUG)
    .maybeSingle();
  if (error) {
    if (String(error.message || '').includes('clinic_hub_addon_entitlements')) return null;
    console.error('[recebe] getRecebeGrant', error);
    throw error;
  }
  return (data as RecebeAddonGrant | null) ?? null;
}

/** Grant ativo para criar novas cobranças (NÃO usa bypass is_beta). */
export function isRecebeGrantActiveForCreate(grant: RecebeAddonGrant | null): boolean {
  if (!grant || grant.status !== 'active') return false;
  return isWithinWindow(grant);
}

export async function assertRecebeCreateAccess(clinicId: string): Promise<RecebeAddonGrant> {
  if (!isRecebeFeatureEnabled()) {
    throw new PlanEntitlementError(
      'Petmi Recebe não está habilitado neste ambiente.',
      'RECEBE_FLAG_DISABLED',
      { clinicId },
    );
  }
  const grant = await getRecebeGrant(clinicId);
  if (!isRecebeGrantActiveForCreate(grant)) {
    throw new PlanEntitlementError(
      'Petmi Recebe não está ativo para esta clínica. Ative o add-on para gerar links.',
      'RECEBE_GRANT_REQUIRED',
      { clinicId, status: grant?.status ?? null },
    );
  }
  return grant!;
}

async function appendEntitlementEvent(opts: {
  clinicId: string;
  entitlementId: string;
  action: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  source?: string | null;
  actorUserId?: string | null;
  reason?: string | null;
  details?: Record<string, unknown>;
}) {
  const { error } = await supabaseAdmin.from('clinic_hub_addon_entitlement_events').insert({
    clinic_id: opts.clinicId,
    entitlement_id: opts.entitlementId,
    module_slug: RECEBE_MODULE_SLUG,
    action: opts.action,
    from_status: opts.fromStatus ?? null,
    to_status: opts.toStatus ?? null,
    source: opts.source ?? null,
    actor_user_id: opts.actorUserId ?? null,
    reason: opts.reason ?? null,
    details_sanitized: opts.details ?? {},
  });
  if (error) console.warn('[recebe] entitlement event', error);
}

export async function upsertRecebeGrant(opts: {
  clinicId: string;
  status: RecebeGrantStatus;
  source: RecebeGrantSource;
  reason?: string | null;
  notes?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  actorUserId?: string | null;
}): Promise<RecebeAddonGrant> {
  const existing = await getRecebeGrant(opts.clinicId);
  const now = new Date().toISOString();
  const row = {
    clinic_id: opts.clinicId,
    module_slug: RECEBE_MODULE_SLUG,
    status: opts.status,
    source: opts.source,
    reason: opts.reason ?? null,
    notes: opts.notes ?? null,
    starts_at: opts.startsAt ?? existing?.starts_at ?? now,
    ends_at: opts.endsAt === undefined ? (existing?.ends_at ?? null) : opts.endsAt,
    updated_by_user_id: opts.actorUserId ?? null,
    updated_at: now,
    activated_at: opts.status === 'active' ? now : (existing?.activated_at ?? now),
    suspended_at: opts.status === 'suspended' ? now : null,
    canceled_at: opts.status === 'canceled' ? now : null,
  };

  const { data, error } = await supabaseAdmin
    .from('clinic_hub_addon_entitlements')
    .upsert(row, { onConflict: 'clinic_id,module_slug' })
    .select('*')
    .single();

  if (error) {
    console.error('[recebe] upsertRecebeGrant', error);
    throw error;
  }

  const grant = data as RecebeAddonGrant;
  await appendEntitlementEvent({
    clinicId: opts.clinicId,
    entitlementId: grant.id,
    action: existing ? 'upsert' : 'create',
    fromStatus: existing?.status ?? null,
    toStatus: grant.status,
    source: grant.source,
    actorUserId: opts.actorUserId,
    reason: opts.reason,
  });
  return grant;
}

export type RecebeOperationalConfigStatus = 'incomplete' | 'ready' | 'error' | 'disabled' | null;

export function deriveRecebeProductStatus(opts: {
  grant: RecebeAddonGrant | null;
  configStatus: RecebeOperationalConfigStatus;
  featureEnabled: boolean;
}): RecebeDerivedStatus {
  if (!opts.featureEnabled) return 'unavailable';
  if (!opts.grant) return 'unavailable';
  if (opts.grant.status === 'suspended') return 'suspended';
  if (opts.grant.status === 'canceled') return 'canceled';
  if (!isWithinWindow(opts.grant)) return 'unavailable';
  if (opts.configStatus === 'ready') return 'active_configured';
  if (opts.configStatus === 'error') return 'active_config_error';
  return 'active_awaiting_config';
}

/** Configuração operacional de um provedor. Não autoriza cobrança. */
export function operationalStatusForProvider(row: {
  provider?: string | null;
  status?: string | null;
  connection_status?: string | null;
} | null | undefined): RecebeOperationalConfigStatus {
  if (!row) return 'incomplete';
  if (row.provider === 'mercadopago') {
    const connection = String(row.connection_status || '');
    if (connection === 'connected' || connection === 'renewal_required' || connection === 'charges_disabled') {
      return 'ready';
    }
    if (
      connection === 'reconnect_required' ||
      connection === 'revoked' ||
      connection === 'verification_required' ||
      row.status === 'error'
    ) {
      return 'error';
    }
    if (connection === 'disconnected' || row.status === 'disabled') return 'disabled';
    return 'incomplete';
  }
  const status = String(row.status || 'incomplete');
  if (status === 'ready' || status === 'error' || status === 'disabled' || status === 'incomplete') {
    return status;
  }
  return 'incomplete';
}

/**
 * Configuração operacional do produto: pronta se qualquer provedor suportado
 * estiver operacionalmente configurado. Independente de permissão do usuário
 * e da elegibilidade efetiva para novas cobranças.
 */
export function combineRecebeOperationalConfigStatus(
  rows: Array<{
    provider?: string | null;
    status?: string | null;
    connection_status?: string | null;
  }>,
): RecebeOperationalConfigStatus {
  const infinitePay = operationalStatusForProvider(rows.find((row) => row.provider === 'infinitepay'));
  const mercadoPago = operationalStatusForProvider(rows.find((row) => row.provider === 'mercadopago'));
  if (infinitePay === 'ready' || mercadoPago === 'ready') return 'ready';
  if (infinitePay === 'error' || mercadoPago === 'error') return 'error';
  if (infinitePay === 'disabled' && mercadoPago === 'disabled') return 'disabled';
  return 'incomplete';
}

export async function buildRecebeSessionAddon(clinicId: string): Promise<{
  slug: 'recebe';
  product_status: RecebeDerivedStatus;
  grant_status: RecebeGrantStatus | null;
  source: RecebeGrantSource | null;
  feature_enabled: boolean;
}> {
  const featureEnabled = isRecebeFeatureEnabled();
  const grant = await getRecebeGrant(clinicId);
  let configStatus: RecebeOperationalConfigStatus = null;
  if (grant && featureEnabled) {
    const { data } = await supabaseAdmin
      .from('hub_tutor_payment_provider_configs')
      .select('status, provider, connection_status')
      .eq('clinic_id', clinicId)
      .is('unit_id', null);
    configStatus = combineRecebeOperationalConfigStatus(data || []);
  }
  return {
    slug: 'recebe',
    product_status: deriveRecebeProductStatus({ grant, configStatus, featureEnabled }),
    grant_status: grant?.status ?? null,
    source: grant?.source ?? null,
    feature_enabled: featureEnabled,
  };
}
