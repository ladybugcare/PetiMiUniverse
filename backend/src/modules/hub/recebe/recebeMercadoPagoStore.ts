import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../../../config/supabase.js';
import type { EncryptedSecretBlob } from './recebeSecrets.js';
import {
  normalizeRecebeMpUserId,
  recebeMpAccountInUseError,
  recebeMpAccountOccupiesBinding,
} from './recebeMercadoPagoUniqueness.js';

export type RecebeMpConnectionStatus =
  | 'not_connected'
  | 'authorization_in_progress'
  | 'connected'
  | 'renewal_required'
  | 'reconnect_required'
  | 'charges_disabled'
  | 'verification_required'
  | 'revoked'
  | 'disconnected';

export type RecebeMpSecretPurpose = 'oauth_access_token' | 'oauth_refresh_token';

export type RecebeMpPublicConnection = {
  mp_user_id?: string | null;
  nickname?: string | null;
  site_id?: string | null;
  live_mode?: boolean | null;
  scopes?: string[];
  token_expires_at?: string | null;
  connected_at?: string | null;
  disconnected_at?: string | null;
  revoked_at?: string | null;
  charges_disabled_at?: string | null;
};

export type RecebeMpConfigRecord = {
  id: string;
  clinic_id: string;
  unit_id: string | null;
  status: string;
  connection_status: RecebeMpConnectionStatus;
  public_config: RecebeMpPublicConnection;
  current_version_id: string | null;
  refresh_lease_until: string | null;
  refresh_lease_owner: string | null;
  connection_epoch: number;
  last_connect_event_id: string | null;
  last_connect_event_at: string | null;
  verification_required: boolean;
  manual_reconciliation_required: boolean;
};

export type RecebeMpOAuthStateRecord = {
  id: string;
  state_hash: string;
  clinic_id: string;
  unit_id: string | null;
  actor_user_id: string;
  environment: string;
  redirect_uri: string;
  verifier: EncryptedSecretBlob;
  expires_at: string;
  consumed_at: string | null;
};

export type RecebeMpSecretRecord = EncryptedSecretBlob & {
  clinic_id: string;
  config_version_id: string;
  purpose: RecebeMpSecretPurpose;
};

export type RecebeMpConnectEventRecord = {
  notification_id: string;
  clinic_id: string;
  action: string;
  mp_user_id: string;
  application_id: string;
  event_at: string;
  outcome: string;
};

export type RecebeMpRotateInput = {
  clinicId: string;
  configId: string;
  newVersionId: string;
  expectedVersionId: string | null;
  expectedEpoch: number;
  leaseOwner: string | null;
  requireLease: boolean;
  publicConfig: RecebeMpPublicConnection;
  connectionStatus: RecebeMpConnectionStatus;
  actorUserId: string | null;
  access: EncryptedSecretBlob;
  refresh: EncryptedSecretBlob;
  nowIso: string;
};

export type RecebeMercadoPagoStore = {
  getConfig(clinicId: string, unitId?: string | null): Promise<RecebeMpConfigRecord | null>;
  upsertConfig(record: RecebeMpConfigRecord): Promise<RecebeMpConfigRecord>;
  createVersion(input: {
    id?: string;
    configId: string;
    clinicId: string;
    publicConfig: RecebeMpPublicConnection;
    actorUserId: string | null;
  }): Promise<{ id: string; version_number: number }>;
  saveSecrets(input: {
    clinicId: string;
    configVersionId: string;
    secrets: Array<{ purpose: RecebeMpSecretPurpose; blob: EncryptedSecretBlob }>;
  }): Promise<void>;
  loadSecrets(clinicId: string, configVersionId: string): Promise<RecebeMpSecretRecord[]>;
  listClinicOauthSecrets(clinicId: string): Promise<RecebeMpSecretRecord[]>;
  deleteSecrets(clinicId: string, configVersionId: string): Promise<void>;
  deleteAllOauthSecrets(clinicId: string): Promise<void>;
  rotateCredentials(input: RecebeMpRotateInput): Promise<RecebeMpConfigRecord>;
  insertState(record: RecebeMpOAuthStateRecord): Promise<void>;
  consumeState(stateHash: string, nowIso: string): Promise<RecebeMpOAuthStateRecord | null>;
  findState(stateHash: string): Promise<RecebeMpOAuthStateRecord | null>;
  acquireRefreshLease(clinicId: string, owner: string, untilIso: string, nowIso: string): Promise<boolean>;
  releaseRefreshLease(clinicId: string, owner: string): Promise<void>;
  listFinancialHistory(clinicId: string): Promise<Array<{ id: string; pending?: boolean }>>;
  listPendingFinancialOperations(clinicId: string): Promise<Array<{ id: string }>>;
  findClinicIdByUserId(userId: string): Promise<string | null>;
  findConnectEvent(notificationId: string): Promise<RecebeMpConnectEventRecord | null>;
  insertConnectEvent(record: RecebeMpConnectEventRecord): Promise<void>;
};

function defaultConfig(clinicId: string, unitId: string | null): RecebeMpConfigRecord {
  return {
    id: randomUUID(),
    clinic_id: clinicId,
    unit_id: unitId,
    status: 'incomplete',
    connection_status: 'not_connected',
    public_config: {},
    current_version_id: null,
    refresh_lease_until: null,
    refresh_lease_owner: null,
    connection_epoch: 0,
    last_connect_event_id: null,
    last_connect_event_at: null,
    verification_required: false,
    manual_reconciliation_required: false,
  };
}

function stale(code: string, message: string): never {
  throw Object.assign(new Error(message), { status: 409, code });
}

export function createMemoryRecebeMercadoPagoStore(): RecebeMercadoPagoStore & {
  seedFinancialHistory(clinicId: string, ids: string[], pendingIds?: string[]): void;
} {
  const configs = new Map<string, RecebeMpConfigRecord>();
  const versions = new Map<string, { id: string; config_id: string; clinic_id: string; version_number: number }>();
  const secrets = new Map<string, RecebeMpSecretRecord[]>();
  const states = new Map<string, RecebeMpOAuthStateRecord>();
  const history = new Map<string, Array<{ id: string; pending?: boolean }>>();
  const events = new Map<string, RecebeMpConnectEventRecord>();
  const keyOf = (clinicId: string, unitId?: string | null) => `${clinicId}::${unitId || ''}`;
  let writeChain = Promise.resolve();
  const withWriteLock = async <T>(fn: () => Promise<T>): Promise<T> => {
    const run = writeChain.then(fn, fn);
    writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const occupyingClinicId = (userId: string, exceptClinicId?: string) => {
    const matches = [...configs.values()].filter(
      (row) =>
        row.clinic_id !== exceptClinicId &&
        recebeMpAccountOccupiesBinding({
          connectionStatus: row.connection_status,
          publicConfig: row.public_config,
          unitId: row.unit_id,
        }) &&
        normalizeRecebeMpUserId(row.public_config.mp_user_id) === userId,
    );
    return matches[0]?.clinic_id ?? null;
  };
    const assertAccountAvailable = (record: Pick<RecebeMpConfigRecord, 'clinic_id' | 'unit_id' | 'connection_status' | 'public_config'>) => {
    const userId = normalizeRecebeMpUserId(record.public_config.mp_user_id);
    if (
      !userId ||
      !recebeMpAccountOccupiesBinding({
        connectionStatus: record.connection_status,
        publicConfig: record.public_config,
        unitId: record.unit_id,
      })
    ) {
      return;
    }
    if (occupyingClinicId(userId, record.clinic_id)) throw recebeMpAccountInUseError();
  };

  const store: RecebeMercadoPagoStore & {
    seedFinancialHistory(clinicId: string, ids: string[], pendingIds?: string[]): void;
  } = {
    seedFinancialHistory(clinicId, ids, pendingIds = []) {
      const pending = new Set(pendingIds);
      history.set(
        clinicId,
        ids.map((id) => ({ id, pending: pending.has(id) })),
      );
    },
    async getConfig(clinicId, unitId = null) {
      const row = configs.get(keyOf(clinicId, unitId));
      return row ? { ...row, public_config: { ...row.public_config } } : null;
    },
    async upsertConfig(record) {
      return withWriteLock(async () => {
        assertAccountAvailable(record);
        configs.set(keyOf(record.clinic_id, record.unit_id), { ...record, public_config: { ...record.public_config } });
        return record;
      });
    },
    async createVersion(input) {
      const current = [...versions.values()].filter((row) => row.config_id === input.configId);
      const version = {
        id: input.id || randomUUID(),
        config_id: input.configId,
        clinic_id: input.clinicId,
        version_number: current.length + 1,
      };
      versions.set(version.id, version);
      return version;
    },
    async saveSecrets(input) {
      secrets.set(
        `${input.clinicId}::${input.configVersionId}`,
        input.secrets.map((item) => ({
          ...item.blob,
          clinic_id: input.clinicId,
          config_version_id: input.configVersionId,
          purpose: item.purpose,
        })),
      );
    },
    async loadSecrets(clinicId, configVersionId) {
      return secrets.get(`${clinicId}::${configVersionId}`) ?? [];
    },
    async listClinicOauthSecrets(clinicId) {
      return [...secrets.values()].flat().filter((item) => item.clinic_id === clinicId);
    },
    async deleteSecrets(clinicId, configVersionId) {
      secrets.delete(`${clinicId}::${configVersionId}`);
    },
    async deleteAllOauthSecrets(clinicId) {
      for (const [key, rows] of secrets.entries()) {
        if (rows.some((row) => row.clinic_id === clinicId)) secrets.delete(key);
      }
    },
    async rotateCredentials(input) {
      return withWriteLock(async () => {
        const config = configs.get(keyOf(input.clinicId, null));
        if (!config || config.id !== input.configId) stale('RECEBE_MP_NOT_CONNECTED', 'Configuração Mercado Pago não encontrada');
        if (config.connection_epoch !== input.expectedEpoch || config.current_version_id !== input.expectedVersionId) {
          stale('RECEBE_MP_STALE_WRITER', 'Escritor obsoleto da conexão Mercado Pago');
        }
        if (config.connection_status === 'disconnected' || config.connection_status === 'revoked') {
          stale('RECEBE_MP_STATUS_BLOCKED', 'Conexão Mercado Pago não aceita persistência neste estado');
        }
        if (input.requireLease) {
          if (
            config.refresh_lease_owner !== input.leaseOwner ||
            !config.refresh_lease_until ||
            config.refresh_lease_until <= input.nowIso
          ) {
            stale('RECEBE_MP_LEASE_EXPIRED', 'Lease de renovação ausente ou expirado');
          }
        }
        if (
          !input.access.ciphertext_b64 ||
          !input.refresh.ciphertext_b64 ||
          !input.access.aad.includes('oauth_access_token') ||
          !input.refresh.aad.includes('oauth_refresh_token') ||
          !input.access.aad.toLowerCase().includes(input.newVersionId.toLowerCase()) ||
          !input.refresh.aad.toLowerCase().includes(input.newVersionId.toLowerCase())
        ) {
          stale('RECEBE_MP_RPC_CIPHERTEXT_REQUIRED', 'Persistência OAuth recusa token em texto puro');
        }
        assertAccountAvailable({
          clinic_id: input.clinicId,
          unit_id: null,
          connection_status: input.connectionStatus,
          public_config: input.publicConfig,
        });
        const currentVersions = [...versions.values()].filter((row) => row.config_id === config.id);
        const version = {
          id: input.newVersionId,
          config_id: config.id,
          clinic_id: input.clinicId,
          version_number: currentVersions.length + 1,
        };
        versions.set(version.id, version);
        secrets.set(
          `${input.clinicId}::${version.id}`,
          [
            { purpose: 'oauth_access_token' as const, blob: input.access },
            { purpose: 'oauth_refresh_token' as const, blob: input.refresh },
          ].map((item) => ({
            ...item.blob,
            clinic_id: input.clinicId,
            config_version_id: version.id,
            purpose: item.purpose,
          })),
        );
        for (const row of [...versions.values()]) {
          if (row.config_id === config.id && row.id !== version.id) {
            secrets.delete(`${input.clinicId}::${row.id}`);
          }
        }
        const saved = {
          ...config,
          current_version_id: version.id,
          public_config: { ...input.publicConfig },
          connection_status: input.connectionStatus,
          connection_epoch: config.connection_epoch + 1,
          refresh_lease_until: null,
          refresh_lease_owner: null,
          verification_required: input.connectionStatus === 'verification_required',
        };
        configs.set(keyOf(input.clinicId, null), saved);
        return { ...saved, public_config: { ...saved.public_config } };
      });
    },
    async insertState(record) {
      states.set(record.state_hash, { ...record });
    },
    async findState(stateHash) {
      return states.get(stateHash) ?? null;
    },
    async consumeState(stateHash, nowIso) {
      const current = states.get(stateHash);
      if (!current) return null;
      if (current.consumed_at) return null;
      if (current.expires_at <= nowIso) return null;
      const consumed = { ...current, consumed_at: nowIso };
      states.set(stateHash, consumed);
      return consumed;
    },
    async acquireRefreshLease(clinicId, owner, untilIso, nowIso) {
      const config = configs.get(keyOf(clinicId, null));
      if (!config) return false;
      if (config.refresh_lease_until && config.refresh_lease_until > nowIso && config.refresh_lease_owner !== owner) {
        return false;
      }
      configs.set(keyOf(clinicId, null), {
        ...config,
        refresh_lease_until: untilIso,
        refresh_lease_owner: owner,
      });
      return true;
    },
    async releaseRefreshLease(clinicId, owner) {
      const config = configs.get(keyOf(clinicId, null));
      if (!config || config.refresh_lease_owner !== owner) return;
      configs.set(keyOf(clinicId, null), {
        ...config,
        refresh_lease_until: null,
        refresh_lease_owner: null,
      });
    },
    async listFinancialHistory(clinicId) {
      return history.get(clinicId) ?? [];
    },
    async listPendingFinancialOperations(clinicId) {
      return (history.get(clinicId) ?? []).filter((row) => row.pending).map((row) => ({ id: row.id }));
    },
    async findClinicIdByUserId(userId) {
      const matches = [...configs.values()].filter(
        (row) =>
          recebeMpAccountOccupiesBinding({
            connectionStatus: row.connection_status,
            publicConfig: row.public_config,
            unitId: row.unit_id,
          }) && normalizeRecebeMpUserId(row.public_config.mp_user_id) === normalizeRecebeMpUserId(userId),
      );
      if (matches.length !== 1) return null;
      return matches[0].clinic_id;
    },
    async findConnectEvent(notificationId) {
      return events.get(notificationId) ?? null;
    },
    async insertConnectEvent(record) {
      events.set(record.notification_id, { ...record });
    },
  };
  return store;
}

function mapConfig(row: Record<string, unknown>): RecebeMpConfigRecord {
  return {
    id: String(row.id),
    clinic_id: String(row.clinic_id),
    unit_id: (row.unit_id as string | null) ?? null,
    status: String(row.status || 'incomplete'),
    connection_status: (row.connection_status as RecebeMpConnectionStatus) || 'not_connected',
    public_config: (row.public_config || {}) as RecebeMpPublicConnection,
    current_version_id: (row.current_version_id as string | null) ?? null,
    refresh_lease_until: (row.refresh_lease_until as string | null) ?? null,
    refresh_lease_owner: (row.refresh_lease_owner as string | null) ?? null,
    connection_epoch: Number(row.connection_epoch || 0),
    last_connect_event_id: (row.last_connect_event_id as string | null) ?? null,
    last_connect_event_at: (row.last_connect_event_at as string | null) ?? null,
    verification_required: row.verification_required === true,
    manual_reconciliation_required: row.manual_reconciliation_required === true,
  };
}

function rpcError(error: { message?: string; hint?: string; code?: string }): never {
  const hint = String(error.hint || '');
  if (hint === 'RECEBE_MP_ACCOUNT_IN_USE' || error.code === '23505') {
    throw recebeMpAccountInUseError();
  }
  throw Object.assign(new Error(error.message || 'Falha na persistência OAuth'), {
    status: 409,
    code: hint || 'RECEBE_MP_PERSIST_FAILED',
  });
}

function throwIfAccountConflict(error: { message?: string; code?: string; hint?: string } | null) {
  if (!error) return;
  if (
    error.code === '23505' ||
    error.hint === 'RECEBE_MP_ACCOUNT_IN_USE' ||
    String(error.message || '').includes('uniq_hub_recebe_mp_user_occupying')
  ) {
    throw recebeMpAccountInUseError();
  }
}

export function createSupabaseRecebeMercadoPagoStore(): RecebeMercadoPagoStore {
  const store: RecebeMercadoPagoStore = {
    async getConfig(clinicId, unitId = null) {
      let query = supabaseAdmin
        .from('hub_tutor_payment_provider_configs')
        .select('*')
        .eq('clinic_id', clinicId)
        .eq('provider', 'mercadopago');
      query = unitId ? query.eq('unit_id', unitId) : query.is('unit_id', null);
      const { data, error } = await query.maybeSingle();
      if (error) throw error;
      return data ? mapConfig(data as Record<string, unknown>) : null;
    },

    async upsertConfig(record) {
      const payload = {
        id: record.id,
        clinic_id: record.clinic_id,
        unit_id: record.unit_id,
        provider: 'mercadopago',
        status: record.status,
        connection_status: record.connection_status,
        public_config: record.public_config,
        current_version_id: record.current_version_id,
        refresh_lease_until: record.refresh_lease_until,
        refresh_lease_owner: record.refresh_lease_owner,
        connection_epoch: record.connection_epoch,
        last_connect_event_id: record.last_connect_event_id,
        last_connect_event_at: record.last_connect_event_at,
        verification_required: record.verification_required,
        manual_reconciliation_required: record.manual_reconciliation_required,
        updated_at: new Date().toISOString(),
      };
      const existing = await store.getConfig(record.clinic_id, record.unit_id);
      if (!existing) {
        const { data, error } = await supabaseAdmin
          .from('hub_tutor_payment_provider_configs')
          .insert(payload)
          .select('*')
          .single();
        if (error) {
          throwIfAccountConflict(error);
          throw error;
        }
        return mapConfig(data as Record<string, unknown>);
      }
      const { data, error } = await supabaseAdmin
        .from('hub_tutor_payment_provider_configs')
        .update(payload)
        .eq('id', existing.id)
        .eq('clinic_id', record.clinic_id)
        .select('*')
        .single();
      if (error) {
        throwIfAccountConflict(error);
        throw error;
      }
      return mapConfig(data as Record<string, unknown>);
    },

    async createVersion(input) {
      const { count } = await supabaseAdmin
        .from('hub_tutor_payment_provider_config_versions')
        .select('id', { count: 'exact', head: true })
        .eq('config_id', input.configId);
      const { data, error } = await supabaseAdmin
        .from('hub_tutor_payment_provider_config_versions')
        .insert({
          id: input.id,
          config_id: input.configId,
          clinic_id: input.clinicId,
          version_number: (count || 0) + 1,
          provider: 'mercadopago',
          public_config: input.publicConfig,
          created_by_user_id: input.actorUserId,
        })
        .select('id, version_number')
        .single();
      if (error) throw error;
      return { id: String(data.id), version_number: Number(data.version_number) };
    },

    async saveSecrets(input) {
      const rows = input.secrets.map((item) => ({
        config_version_id: input.configVersionId,
        clinic_id: input.clinicId,
        purpose: item.purpose,
        crypto_version: item.blob.crypto_version,
        kek_key_id: item.blob.kek_key_id,
        nonce_b64: item.blob.nonce_b64,
        auth_tag_b64: item.blob.auth_tag_b64,
        ciphertext_b64: item.blob.ciphertext_b64,
        aad: item.blob.aad,
        api_key_last4: item.blob.api_key_last4,
      }));
      const { error } = await supabaseAdmin.from('hub_tutor_payment_provider_secrets').insert(rows);
      if (error) throw error;
    },

    async loadSecrets(clinicId, configVersionId) {
      const { data, error } = await supabaseAdmin
        .from('hub_tutor_payment_provider_secrets')
        .select('*')
        .eq('clinic_id', clinicId)
        .eq('config_version_id', configVersionId)
        .in('purpose', ['oauth_access_token', 'oauth_refresh_token']);
      if (error) throw error;
      return (data || []) as RecebeMpSecretRecord[];
    },

    async listClinicOauthSecrets(clinicId) {
      const { data, error } = await supabaseAdmin
        .from('hub_tutor_payment_provider_secrets')
        .select('*')
        .eq('clinic_id', clinicId)
        .in('purpose', ['oauth_access_token', 'oauth_refresh_token']);
      if (error) throw error;
      return (data || []) as RecebeMpSecretRecord[];
    },

    async deleteSecrets(clinicId, configVersionId) {
      const { error } = await supabaseAdmin
        .from('hub_tutor_payment_provider_secrets')
        .delete()
        .eq('clinic_id', clinicId)
        .eq('config_version_id', configVersionId)
        .in('purpose', ['oauth_access_token', 'oauth_refresh_token']);
      if (error) throw error;
    },

    async deleteAllOauthSecrets(clinicId) {
      const { error } = await supabaseAdmin
        .from('hub_tutor_payment_provider_secrets')
        .delete()
        .eq('clinic_id', clinicId)
        .in('purpose', ['oauth_access_token', 'oauth_refresh_token']);
      if (error) throw error;
    },

    async rotateCredentials(input) {
      const { data, error } = await supabaseAdmin.rpc('hub_recebe_mp_rotate_oauth_credentials', {
        p_clinic_id: input.clinicId,
        p_config_id: input.configId,
        p_new_version_id: input.newVersionId,
        p_expected_version_id: input.expectedVersionId,
        p_expected_epoch: input.expectedEpoch,
        p_lease_owner: input.leaseOwner,
        p_require_lease: input.requireLease,
        p_public_config: input.publicConfig,
        p_connection_status: input.connectionStatus,
        p_actor_user_id: input.actorUserId,
        p_access_crypto_version: input.access.crypto_version,
        p_access_kek_key_id: input.access.kek_key_id,
        p_access_nonce_b64: input.access.nonce_b64,
        p_access_auth_tag_b64: input.access.auth_tag_b64,
        p_access_ciphertext_b64: input.access.ciphertext_b64,
        p_access_aad: input.access.aad,
        p_refresh_crypto_version: input.refresh.crypto_version,
        p_refresh_kek_key_id: input.refresh.kek_key_id,
        p_refresh_nonce_b64: input.refresh.nonce_b64,
        p_refresh_auth_tag_b64: input.refresh.auth_tag_b64,
        p_refresh_ciphertext_b64: input.refresh.ciphertext_b64,
        p_refresh_aad: input.refresh.aad,
        p_now: input.nowIso,
      });
      if (error) rpcError(error);
      const saved = await store.getConfig(input.clinicId, null);
      if (!saved || saved.current_version_id !== data) {
        throw Object.assign(new Error('Persistência OAuth não confirmou a versão ativa'), {
          status: 500,
          code: 'RECEBE_MP_PERSIST_FAILED',
        });
      }
      return saved;
    },

    async insertState(record) {
      const { error } = await supabaseAdmin.from('hub_recebe_mp_oauth_states').insert({
        id: record.id,
        state_hash: record.state_hash,
        clinic_id: record.clinic_id,
        unit_id: record.unit_id,
        actor_user_id: record.actor_user_id,
        environment: record.environment,
        redirect_uri: record.redirect_uri,
        verifier_crypto_version: record.verifier.crypto_version,
        verifier_kek_key_id: record.verifier.kek_key_id,
        verifier_nonce_b64: record.verifier.nonce_b64,
        verifier_auth_tag_b64: record.verifier.auth_tag_b64,
        verifier_ciphertext_b64: record.verifier.ciphertext_b64,
        verifier_aad: record.verifier.aad,
        expires_at: record.expires_at,
        consumed_at: record.consumed_at,
      });
      if (error) throw error;
    },

    async findState(stateHash) {
      const { data, error } = await supabaseAdmin
        .from('hub_recebe_mp_oauth_states')
        .select('*')
        .eq('state_hash', stateHash)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return {
        id: String(data.id),
        state_hash: String(data.state_hash),
        clinic_id: String(data.clinic_id),
        unit_id: (data.unit_id as string | null) ?? null,
        actor_user_id: String(data.actor_user_id),
        environment: String(data.environment),
        redirect_uri: String(data.redirect_uri),
        verifier: {
          crypto_version: data.verifier_crypto_version,
          kek_key_id: data.verifier_kek_key_id,
          nonce_b64: data.verifier_nonce_b64,
          auth_tag_b64: data.verifier_auth_tag_b64,
          ciphertext_b64: data.verifier_ciphertext_b64,
          aad: data.verifier_aad,
          api_key_last4: '',
        },
        expires_at: String(data.expires_at),
        consumed_at: (data.consumed_at as string | null) ?? null,
      };
    },

    async consumeState(stateHash, nowIso) {
      const { data, error } = await supabaseAdmin
        .from('hub_recebe_mp_oauth_states')
        .update({ consumed_at: nowIso })
        .eq('state_hash', stateHash)
        .is('consumed_at', null)
        .gt('expires_at', nowIso)
        .select('*')
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return store.findState(stateHash);
    },

    async acquireRefreshLease(clinicId, owner, untilIso, nowIso) {
      const config = await store.getConfig(clinicId, null);
      if (!config) return false;
      const { data, error } = await supabaseAdmin
        .from('hub_tutor_payment_provider_configs')
        .update({ refresh_lease_until: untilIso, refresh_lease_owner: owner })
        .eq('id', config.id)
        .eq('clinic_id', clinicId)
        .or(`refresh_lease_until.is.null,refresh_lease_until.lte.${nowIso},refresh_lease_owner.eq.${owner}`)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      return Boolean(data);
    },

    async releaseRefreshLease(clinicId, owner) {
      const config = await store.getConfig(clinicId, null);
      if (!config) return;
      const { error } = await supabaseAdmin
        .from('hub_tutor_payment_provider_configs')
        .update({ refresh_lease_until: null, refresh_lease_owner: null })
        .eq('id', config.id)
        .eq('clinic_id', clinicId)
        .eq('refresh_lease_owner', owner);
      if (error) throw error;
    },

    async listFinancialHistory(clinicId) {
      const { data, error } = await supabaseAdmin
        .from('hub_payment_intents')
        .select('id, status')
        .eq('clinic_id', clinicId)
        .eq('provider', 'mercadopago');
      if (error) throw error;
      return (data || []).map((row) => ({
        id: String(row.id),
        pending: ['draft', 'creating', 'creation_unknown', 'open', 'expired'].includes(String(row.status)),
      }));
    },

    async listPendingFinancialOperations(clinicId) {
      const historyRows = await store.listFinancialHistory(clinicId);
      const pending = historyRows.filter((row) => row.pending).map((row) => ({ id: row.id }));
      const { data, error } = await supabaseAdmin
        .from('hub_payment_provider_transactions')
        .select('id, accounting_status, provider_status')
        .eq('clinic_id', clinicId)
        .eq('provider', 'mercadopago');
      if (error) throw error;
      for (const row of data || []) {
        const accountingOpen = !['allocated', 'allocated_via_credit'].includes(String(row.accounting_status));
        const refundOpen = row.provider_status === 'refund_reported';
        if (accountingOpen || refundOpen || row.accounting_status === 'partially_allocated') {
          pending.push({ id: String(row.id) });
        }
      }
      const exceptions = await supabaseAdmin
        .from('hub_payment_exceptions')
        .select('id, intent_id, provider_transaction_id, status')
        .eq('clinic_id', clinicId)
        .eq('status', 'open');
      if (exceptions.error) throw exceptions.error;
      const intentIds = new Set(historyRows.map((row) => row.id));
      const transactionIds = new Set((data || []).map((row) => String(row.id)));
      for (const row of exceptions.data || []) {
        const intentId = row.intent_id ? String(row.intent_id) : '';
        const transactionId = row.provider_transaction_id ? String(row.provider_transaction_id) : '';
        if ((intentId && intentIds.has(intentId)) || (transactionId && transactionIds.has(transactionId))) {
          pending.push({ id: String(row.id) });
        }
      }
      return pending;
    },

    async findClinicIdByUserId(userId) {
      const { data, error } = await supabaseAdmin
        .from('hub_tutor_payment_provider_configs')
        .select('clinic_id, public_config, connection_status, unit_id')
        .eq('provider', 'mercadopago')
        .is('unit_id', null);
      if (error) throw error;
      const matches = (data || []).filter((row) =>
        recebeMpAccountOccupiesBinding({
          connectionStatus: row.connection_status as RecebeMpConnectionStatus,
          publicConfig: (row.public_config || {}) as RecebeMpPublicConnection,
          unitId: (row.unit_id as string | null) ?? null,
        }) &&
        normalizeRecebeMpUserId((row.public_config as RecebeMpPublicConnection | null)?.mp_user_id) ===
          normalizeRecebeMpUserId(userId),
      );
      if (matches.length !== 1) return null;
      return String(matches[0].clinic_id);
    },

    async findConnectEvent(notificationId) {
      const { data, error } = await supabaseAdmin
        .from('hub_recebe_mp_connect_events')
        .select('*')
        .eq('notification_id', notificationId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return {
        notification_id: String(data.notification_id),
        clinic_id: String(data.clinic_id),
        action: String(data.action),
        mp_user_id: String(data.mp_user_id),
        application_id: String(data.application_id),
        event_at: String(data.event_at),
        outcome: String(data.outcome),
      };
    },

    async insertConnectEvent(record) {
      const { error } = await supabaseAdmin.from('hub_recebe_mp_connect_events').insert(record);
      if (error && !String(error.message || '').includes('duplicate')) throw error;
    },
  };
  return store;
}

export async function ensureRecebeMpConfig(
  store: RecebeMercadoPagoStore,
  clinicId: string,
): Promise<RecebeMpConfigRecord> {
  const existing = await store.getConfig(clinicId, null);
  if (existing) return existing;
  return store.upsertConfig(defaultConfig(clinicId, null));
}
