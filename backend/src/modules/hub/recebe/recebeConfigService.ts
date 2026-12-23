import { supabaseAdmin } from '../../../config/supabase.js';
import { decryptApiKey, encryptApiKey, maskApiKeyLast4 } from './recebeSecrets.js';

export type ProviderPublicConfig = {
  handle: string;
  default_valid_hours?: number;
  infinite_tap_enabled?: boolean;
  doc_number?: string | null;
};

export async function getClinicProviderConfig(
  clinicId: string,
  provider: 'infinitepay' | 'mercadopago',
  unitId?: string | null,
) {
  if (unitId) {
    const { data: unitCfg } = await supabaseAdmin
      .from('hub_tutor_payment_provider_configs')
      .select('*')
      .eq('clinic_id', clinicId)
      .eq('provider', provider)
      .eq('unit_id', unitId)
      .maybeSingle();
    if (unitCfg) return unitCfg;
  }
  const { data } = await supabaseAdmin
    .from('hub_tutor_payment_provider_configs')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('provider', provider)
    .is('unit_id', null)
    .maybeSingle();
  return data;
}

export async function getClinicInfinitePayConfig(clinicId: string, unitId?: string | null) {
  return getClinicProviderConfig(clinicId, 'infinitepay', unitId);
}

export async function getConfigVersion(versionId: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_tutor_payment_provider_config_versions')
    .select('*')
    .eq('id', versionId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function loadApiKeyForVersion(opts: {
  clinicId: string;
  configVersionId: string;
}): Promise<{ apiKey: string; handle: string; publicConfig: ProviderPublicConfig }> {
  const version = await getConfigVersion(opts.configVersionId);
  if (!version || version.clinic_id !== opts.clinicId) {
    throw new Error('Versão de configuração do provedor não encontrada');
  }
  const { data: secret, error } = await supabaseAdmin
    .from('hub_tutor_payment_provider_secrets')
    .select('*')
    .eq('config_version_id', opts.configVersionId)
    .eq('clinic_id', opts.clinicId)
    .eq('purpose', 'api_key')
    .maybeSingle();
  if (error || !secret) throw new Error('Credencial do provedor não encontrada para esta versão');
  const apiKey = decryptApiKey(secret);
  const publicConfig = (version.public_config || {}) as ProviderPublicConfig;
  const handle = String(publicConfig.handle || '').replace(/^\$/, '');
  if (!handle) throw new Error('Handle InfinitePay ausente na configuração');
  return { apiKey, handle, publicConfig };
}

export async function upsertInfinitePayConfig(opts: {
  clinicId: string;
  unitId?: string | null;
  handle: string;
  apiKey?: string | null;
  defaultValidHours?: number;
  infiniteTapEnabled?: boolean;
  docNumber?: string | null;
  actorUserId?: string | null;
}) {
  const handle = opts.handle.replace(/^\$/, '').trim();
  if (!handle) throw new Error('InfiniteTag (handle) é obrigatória');
  const incomingKey = String(opts.apiKey || '').trim();

  let config = await getClinicInfinitePayConfig(opts.clinicId, opts.unitId ?? null);
  if (!config) {
    const insert: Record<string, unknown> = {
      clinic_id: opts.clinicId,
      provider: 'infinitepay',
      status: 'incomplete',
      public_config: { handle, default_valid_hours: opts.defaultValidHours ?? 72 },
    };
    if (opts.unitId) insert.unit_id = opts.unitId;
    const { data, error } = await supabaseAdmin
      .from('hub_tutor_payment_provider_configs')
      .insert(insert)
      .select('*')
      .single();
    if (error) throw error;
    config = data;
  }

  const { count } = await supabaseAdmin
    .from('hub_tutor_payment_provider_config_versions')
    .select('id', { count: 'exact', head: true })
    .eq('config_id', config.id);

  const previous = (config.public_config || {}) as ProviderPublicConfig;
  const versionNumber = (count || 0) + 1;
  const publicConfig: ProviderPublicConfig = {
    handle,
    default_valid_hours: opts.defaultValidHours ?? previous.default_valid_hours ?? 72,
    infinite_tap_enabled:
      opts.infiniteTapEnabled ?? previous.infinite_tap_enabled ?? false,
    doc_number:
      opts.docNumber !== undefined
        ? String(opts.docNumber || '').replace(/\D/g, '') || null
        : previous.doc_number ?? null,
  };

  const { data: version, error: vErr } = await supabaseAdmin
    .from('hub_tutor_payment_provider_config_versions')
    .insert({
      config_id: config.id,
      clinic_id: opts.clinicId,
      version_number: versionNumber,
      provider: 'infinitepay',
      public_config: publicConfig,
      created_by_user_id: opts.actorUserId ?? null,
    })
    .select('*')
    .single();
  if (vErr) throw vErr;

  let apiKeyLast4: string | null = null;
  if (incomingKey) {
    if (!incomingKey.startsWith('inchk_')) {
      throw new Error('API Key inválida');
    }
    const blob = encryptApiKey({
      apiKey: incomingKey,
      clinicId: opts.clinicId,
      configVersionId: version.id,
      provider: 'infinitepay',
    });
    const { error: sErr } = await supabaseAdmin.from('hub_tutor_payment_provider_secrets').insert({
      config_version_id: version.id,
      clinic_id: opts.clinicId,
      purpose: 'api_key',
      crypto_version: blob.crypto_version,
      kek_key_id: blob.kek_key_id,
      nonce_b64: blob.nonce_b64,
      auth_tag_b64: blob.auth_tag_b64,
      ciphertext_b64: blob.ciphertext_b64,
      aad: blob.aad,
      api_key_last4: blob.api_key_last4,
    });
    if (sErr) throw sErr;
    apiKeyLast4 = blob.api_key_last4;
  } else {
    if (!config.current_version_id) {
      throw new Error('API Key inválida');
    }
    const previousCreds = await loadApiKeyForVersion({
      clinicId: opts.clinicId,
      configVersionId: String(config.current_version_id),
    });
    const blob = encryptApiKey({
      apiKey: previousCreds.apiKey,
      clinicId: opts.clinicId,
      configVersionId: version.id,
      provider: 'infinitepay',
    });
    const { error: sErr } = await supabaseAdmin.from('hub_tutor_payment_provider_secrets').insert({
      config_version_id: version.id,
      clinic_id: opts.clinicId,
      purpose: 'api_key',
      crypto_version: blob.crypto_version,
      kek_key_id: blob.kek_key_id,
      nonce_b64: blob.nonce_b64,
      auth_tag_b64: blob.auth_tag_b64,
      ciphertext_b64: blob.ciphertext_b64,
      aad: blob.aad,
      api_key_last4: blob.api_key_last4,
    });
    if (sErr) throw sErr;
    apiKeyLast4 = blob.api_key_last4;
  }

  const { data: updated, error: uErr } = await supabaseAdmin
    .from('hub_tutor_payment_provider_configs')
    .update({
      status: 'ready',
      public_config: publicConfig,
      current_version_id: version.id,
      health_error: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', config.id)
    .select('*')
    .single();
  if (uErr) throw uErr;

  return {
    config: updated,
    version,
    api_key_masked: maskApiKeyLast4(apiKeyLast4),
  };
}

export function serializeConfigPublic(config: Record<string, unknown> | null, last4?: string | null) {
  if (!config) return null;
  const pc = (config.public_config || {}) as ProviderPublicConfig;
  return {
    id: config.id,
    clinic_id: config.clinic_id,
    unit_id: config.unit_id ?? null,
    provider: config.provider,
    status: config.status,
    handle: pc.handle ?? null,
    default_valid_hours: pc.default_valid_hours ?? 72,
    infinite_tap_enabled: pc.infinite_tap_enabled === true,
    doc_number: pc.doc_number ?? null,
    current_version_id: config.current_version_id ?? null,
    has_api_key: Boolean(config.current_version_id),
    api_key_masked: maskApiKeyLast4(last4),
    health_error: config.health_error ?? null,
  };
}
