import { randomUUID } from 'node:crypto';
import { isRecebeFeatureEnabled } from './recebeFeatureFlag.js';
import { isRecebeMercadoPagoCheckoutEnabled } from './recebeMercadoPagoFeatureFlag.js';
import { getRecebeGrant } from './recebeEntitlements.js';
import {
  assertNoBillingCredentialFallback,
  readRecebeMercadoPagoAppConfig,
  type RecebeMercadoPagoAppConfig,
} from './recebeMercadoPagoAppConfig.js';
import { assertRecebeMercadoPagoOAuthEnabled } from './recebeMercadoPagoOAuthFlag.js';
import type { RecebeMercadoPagoOAuthClient } from './recebeMercadoPagoOAuthClient.js';
import {
  buildRecebeMercadoPagoAuthorizationUrl,
  createRecebeMercadoPagoPkce,
  createRecebeMercadoPagoState,
  hashRecebeMercadoPagoState,
  hasRequiredRecebeMercadoPagoScopes,
  parseScopeList,
  RECEBE_MP_RENEW_AHEAD_MS,
  RECEBE_MP_STATE_TTL_MS,
} from './recebeMercadoPagoPkce.js';
import { decryptRecebeSecret, encryptRecebeSecret } from './recebeSecrets.js';
import { sanitizeRecebeMercadoPagoText } from './recebeMercadoPagoSanitize.js';
import {
  ensureRecebeMpConfig,
  type RecebeMercadoPagoStore,
  type RecebeMpConfigRecord,
  type RecebeMpConnectionStatus,
  type RecebeMpPublicConnection,
  type RecebeMpRotateInput,
} from './recebeMercadoPagoStore.js';
import {
  RECEBE_MP_ACCOUNT_IN_USE_CODE,
  RECEBE_MP_ACCOUNT_IN_USE_MESSAGE,
} from './recebeMercadoPagoUniqueness.js';

export type RecebeMpConnectionPublicStatus = RecebeMpConnectionStatus | 'status_unavailable';

export type RecebeMpConnectionPublicView = {
  status: RecebeMpConnectionPublicStatus;
  account_nickname: string | null;
  user_id_suffix: string | null;
  charges_available: boolean;
  verification_required: boolean;
  manual_reconciliation_required: boolean;
  pending_operations: boolean;
  disconnect_blocked: boolean;
};

export function unavailableRecebeMpConnectionView(): RecebeMpConnectionPublicView {
  return {
    status: 'status_unavailable',
    account_nickname: null,
    user_id_suffix: null,
    charges_available: false,
    verification_required: false,
    manual_reconciliation_required: false,
    pending_operations: false,
    disconnect_blocked: false,
  };
}

export type RecebeMpConnectNotification = {
  notificationId?: string | null;
  action: string;
  userId: string;
  applicationId: string;
  eventAt?: string | null;
};

export type RecebeMercadoPagoConnectionService = ReturnType<
  typeof createRecebeMercadoPagoConnectionService
>;

type GrantLookup = (clinicId: string) => Promise<{ status: string } | null>;

const LEASE_MS = 30_000;
const RENEWABLE_STATUSES: RecebeMpConnectionStatus[] = ['connected', 'renewal_required', 'charges_disabled'];

function fail(message: string, status: number, code: string): never {
  throw Object.assign(new Error(sanitizeRecebeMercadoPagoText(message)), { status, code });
}

function suffixOf(userId: string | null | undefined): string | null {
  const value = String(userId || '');
  if (!value) return null;
  return value.slice(-4);
}

function publicView(
  config: RecebeMpConfigRecord | null,
  pendingOperations = false,
): RecebeMpConnectionPublicView {
  const pc = config?.public_config || {};
  const status = config?.connection_status || 'not_connected';
  const holdsCredentials = !['not_connected', 'disconnected', 'authorization_in_progress'].includes(status);
  return {
    status,
    account_nickname: pc.nickname ?? null,
    user_id_suffix: suffixOf(pc.mp_user_id),
    charges_available: isRecebeMercadoPagoCheckoutEnabled() && status === 'connected',
    verification_required: config?.verification_required === true || status === 'verification_required',
    manual_reconciliation_required: config?.manual_reconciliation_required === true,
    pending_operations: pendingOperations,
    disconnect_blocked: pendingOperations && holdsCredentials,
  };
}

function mapHubStatus(connection: RecebeMpConnectionStatus): string {
  if (connection === 'connected' || connection === 'renewal_required' || connection === 'charges_disabled') {
    return 'ready';
  }
  if (
    connection === 'reconnect_required' ||
    connection === 'revoked' ||
    connection === 'verification_required'
  ) {
    return 'error';
  }
  if (connection === 'disconnected') return 'disabled';
  return 'incomplete';
}

function tokenStillValid(config: RecebeMpConfigRecord, nowMs: number): boolean {
  const expiresAt = config.public_config.token_expires_at
    ? Date.parse(config.public_config.token_expires_at)
    : 0;
  return Boolean(expiresAt) && expiresAt - nowMs > RECEBE_MP_RENEW_AHEAD_MS;
}

async function persistTokens(opts: {
  store: RecebeMercadoPagoStore;
  config: RecebeMpConfigRecord;
  clinicId: string;
  actorUserId: string | null;
  accessToken: string;
  refreshToken: string;
  publicConfig: RecebeMpPublicConnection;
  connectionStatus: RecebeMpConnectionStatus;
  requireLease?: boolean;
  leaseOwner?: string | null;
  nowIso: string;
}): Promise<RecebeMpConfigRecord> {
  const newVersionId = randomUUID();
  const input: RecebeMpRotateInput = {
    clinicId: opts.clinicId,
    configId: opts.config.id,
    newVersionId,
    expectedVersionId: opts.config.current_version_id,
    expectedEpoch: opts.config.connection_epoch,
    leaseOwner: opts.leaseOwner ?? null,
    requireLease: opts.requireLease === true,
    publicConfig: opts.publicConfig,
    connectionStatus: opts.connectionStatus,
    actorUserId: opts.actorUserId,
    access: encryptRecebeSecret({
      plaintext: opts.accessToken,
      clinicId: opts.clinicId,
      configVersionId: newVersionId,
      provider: 'mercadopago',
      purpose: 'oauth_access_token',
    }),
    refresh: encryptRecebeSecret({
      plaintext: opts.refreshToken,
      clinicId: opts.clinicId,
      configVersionId: newVersionId,
      provider: 'mercadopago',
      purpose: 'oauth_refresh_token',
    }),
    nowIso: opts.nowIso,
  };
  return opts.store.rotateCredentials(input);
}

async function loadTokenPair(
  store: RecebeMercadoPagoStore,
  clinicId: string,
  versionId: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  const secrets = await store.loadSecrets(clinicId, versionId);
  const access = secrets.find((item) => item.purpose === 'oauth_access_token');
  const refresh = secrets.find((item) => item.purpose === 'oauth_refresh_token');
  if (!access || !refresh) fail('Credencial OAuth ausente para esta clínica', 409, 'RECEBE_MP_CREDENTIAL_MISSING');
  if (access.clinic_id !== clinicId || refresh.clinic_id !== clinicId) {
    fail('Credencial OAuth isolada por clínica', 403, 'RECEBE_MP_CLINIC_ISOLATION');
  }
  return {
    accessToken: decryptRecebeSecret(access),
    refreshToken: decryptRecebeSecret(refresh),
  };
}

export function createRecebeMercadoPagoConnectionService(deps: {
  store: RecebeMercadoPagoStore;
  client: RecebeMercadoPagoOAuthClient;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  getGrant?: GrantLookup;
  persistTokensImpl?: typeof persistTokens;
}) {
  const now = deps.now ?? (() => new Date());
  const env = deps.env ?? process.env;
  const getGrant = deps.getGrant ?? getRecebeGrant;
  const persist = deps.persistTokensImpl ?? persistTokens;

  async function assertClinicRecebeActive(clinicId: string) {
    if (!isRecebeFeatureEnabled(env)) {
      fail('Petmi Recebe desabilitado neste ambiente', 403, 'RECEBE_FLAG_DISABLED');
    }
    const grant = await getGrant(clinicId);
    if (!grant || grant.status !== 'active') {
      fail('Ative o add-on Petmi Recebe antes de conectar o Mercado Pago', 403, 'RECEBE_GRANT_REQUIRED');
    }
  }

  async function assertClinicCanAuthorize(clinicId: string) {
    await assertClinicRecebeActive(clinicId);
    assertRecebeMercadoPagoOAuthEnabled(env);
  }

  function appConfig(): RecebeMercadoPagoAppConfig {
    assertNoBillingCredentialFallback(env);
    return readRecebeMercadoPagoAppConfig(env);
  }

  async function markStatus(
    clinicId: string,
    status: RecebeMpConnectionStatus,
    patch: RecebeMpPublicConnection = {},
    extras: Partial<RecebeMpConfigRecord> = {},
  ) {
    const config = await ensureRecebeMpConfig(deps.store, clinicId);
    const publicConfig = { ...config.public_config, ...patch };
    return deps.store.upsertConfig({
      ...config,
      ...extras,
      status: mapHubStatus(status),
      connection_status: status,
      public_config: publicConfig,
      connection_epoch: config.connection_epoch + 1,
      verification_required: status === 'verification_required' || extras.verification_required === true,
    });
  }

  async function hasValidOauthCredentials(config: RecebeMpConfigRecord | null): Promise<boolean> {
    if (!config?.current_version_id) return false;
    const secrets = await deps.store.loadSecrets(config.clinic_id, config.current_version_id);
    return (
      secrets.some((item) => item.purpose === 'oauth_access_token') &&
      secrets.some((item) => item.purpose === 'oauth_refresh_token')
    );
  }

  return {
    async getPublicConnection(clinicId: string): Promise<RecebeMpConnectionPublicView> {
      const config = await deps.store.getConfig(clinicId, null);
      const pending = await deps.store.listPendingFinancialOperations(clinicId);
      return publicView(config, pending.length > 0);
    },

    async startAuthorization(input: {
      clinicId: string;
      actorUserId: string;
      unitId?: string | null;
    }): Promise<{ authorization_url: string; expires_at: string }> {
      await assertClinicCanAuthorize(input.clinicId);
      if (!input.actorUserId) fail('usuário autenticado é obrigatório', 401, 'RECEBE_MP_ACTOR_REQUIRED');
      const app = appConfig();
      const config = await ensureRecebeMpConfig(deps.store, input.clinicId);
      const pkce = createRecebeMercadoPagoPkce();
      const state = createRecebeMercadoPagoState();
      const stateId = randomUUID();
      const expiresAt = new Date(now().getTime() + RECEBE_MP_STATE_TTL_MS).toISOString();
      await deps.store.insertState({
        id: stateId,
        state_hash: hashRecebeMercadoPagoState(state),
        clinic_id: input.clinicId,
        unit_id: input.unitId ?? null,
        actor_user_id: input.actorUserId,
        environment: app.environment,
        redirect_uri: app.redirectUri,
        verifier: encryptRecebeSecret({
          plaintext: pkce.verifier,
          clinicId: input.clinicId,
          configVersionId: stateId,
          provider: 'mercadopago',
          purpose: 'oauth_pkce_verifier',
        }),
        expires_at: expiresAt,
        consumed_at: null,
      });
      await deps.store.upsertConfig({
        ...config,
        connection_status: 'authorization_in_progress',
        status: mapHubStatus('authorization_in_progress'),
        connection_epoch: config.connection_epoch + 1,
      });
      return {
        authorization_url: buildRecebeMercadoPagoAuthorizationUrl({
          clientId: app.clientId,
          redirectUri: app.redirectUri,
          state,
          challenge: pkce.challenge,
        }),
        expires_at: expiresAt,
      };
    },

    async completeCallback(input: {
      code?: string | null;
      state?: string | null;
      error?: string | null;
      expectedClinicId?: string | null;
      expectedActorUserId?: string | null;
    }): Promise<RecebeMpConnectionPublicView> {
      assertRecebeMercadoPagoOAuthEnabled(env);
      const app = appConfig();
      if (input.error) fail('Autorização Mercado Pago recusada', 400, 'RECEBE_MP_OAUTH_DENIED');
      const state = String(input.state || '');
      const code = String(input.code || '');
      if (!state || !code) fail('Callback OAuth incompleto', 400, 'RECEBE_MP_OAUTH_CALLBACK_INVALID');

      const stateHash = hashRecebeMercadoPagoState(state);
      const existing = await deps.store.findState(stateHash);
      if (!existing) fail('State OAuth inválido', 400, 'RECEBE_MP_STATE_INVALID');
      if (existing.consumed_at) fail('State OAuth já utilizado', 409, 'RECEBE_MP_STATE_REUSED');
      if (existing.expires_at <= now().toISOString()) fail('State OAuth expirado', 400, 'RECEBE_MP_STATE_EXPIRED');
      if (existing.environment !== app.environment) fail('State OAuth de outro ambiente', 403, 'RECEBE_MP_STATE_ENV');
      if (existing.redirect_uri !== app.redirectUri) fail('Redirect URI divergente', 403, 'RECEBE_MP_REDIRECT_MISMATCH');
      if (input.expectedClinicId && input.expectedClinicId !== existing.clinic_id) {
        fail('Tentativa de troca de estabelecimento', 403, 'RECEBE_MP_CLINIC_MISMATCH');
      }
      if (input.expectedActorUserId && input.expectedActorUserId !== existing.actor_user_id) {
        fail('State OAuth vinculado a outro usuário', 403, 'RECEBE_MP_ACTOR_MISMATCH');
      }

      const consumed = await deps.store.consumeState(stateHash, now().toISOString());
      if (!consumed) fail('State OAuth já utilizado ou expirado', 409, 'RECEBE_MP_STATE_REUSED');

      const verifier = decryptRecebeSecret(consumed.verifier);
      let tokens;
      try {
        tokens = await deps.client.exchangeAuthorizationCode({
          clientId: app.clientId,
          clientSecret: app.clientSecret,
          code,
          redirectUri: app.redirectUri,
          codeVerifier: verifier,
          testToken: app.environment === 'test',
        });
      } catch (error) {
        await markStatus(consumed.clinic_id, 'not_connected');
        fail(
          (error as Error).message || 'PKCE ou troca OAuth inválida',
          400,
          (error as { code?: string }).code || 'RECEBE_MP_PKCE_INVALID',
        );
      }

      const identity = await deps.client.getCurrentUser(tokens.access_token);
      if (String(identity.id) !== String(tokens.user_id)) {
        await markStatus(consumed.clinic_id, 'not_connected');
        fail('Identidade da conta autorizada diverge do token', 409, 'RECEBE_MP_IDENTITY_MISMATCH');
      }
      if (String(identity.site_id || '') !== 'MLB') {
        await markStatus(consumed.clinic_id, 'not_connected');
        fail('A conta Mercado Pago precisa ser do Brasil', 409, 'RECEBE_MP_SITE_INVALID');
      }
      if (!hasRequiredRecebeMercadoPagoScopes(tokens.scope)) {
        await markStatus(consumed.clinic_id, 'not_connected');
        fail('Permissões OAuth insuficientes', 409, 'RECEBE_MP_SCOPE_MISSING');
      }
      if (typeof tokens.live_mode === 'boolean') {
        const expectedLive = app.environment === 'prod';
        if (tokens.live_mode !== expectedLive) {
          await markStatus(consumed.clinic_id, 'not_connected');
          fail('Ambiente da credencial incompatível', 409, 'RECEBE_MP_LIVE_MODE_MISMATCH');
        }
      }

      const config = await ensureRecebeMpConfig(deps.store, consumed.clinic_id);
      const previousUserId = config.public_config.mp_user_id;
      if (previousUserId && previousUserId !== String(identity.id) && config.connection_status !== 'disconnected') {
        await markStatus(consumed.clinic_id, config.connection_status === 'connected' ? 'connected' : 'reconnect_required');
        fail(
          'A reconexão precisa confirmar a mesma conta Mercado Pago. A troca silenciosa está bloqueada.',
          409,
          'RECEBE_MP_ACCOUNT_MISMATCH',
        );
      }

      const occupyingClinicId = await deps.store.findClinicIdByUserId(String(identity.id));
      if (occupyingClinicId && occupyingClinicId !== consumed.clinic_id) {
        const restoreStatus =
          previousUserId && config.connection_status !== 'disconnected'
            ? 'reconnect_required'
            : config.public_config.disconnected_at
              ? 'disconnected'
              : 'not_connected';
        await markStatus(consumed.clinic_id, restoreStatus);
        fail(RECEBE_MP_ACCOUNT_IN_USE_MESSAGE, 409, RECEBE_MP_ACCOUNT_IN_USE_CODE);
      }

      const expiresAt = new Date(now().getTime() + Math.max(0, tokens.expires_in) * 1000).toISOString();
      const publicConfig: RecebeMpPublicConnection = {
        mp_user_id: String(identity.id),
        nickname: identity.nickname ?? null,
        site_id: identity.site_id ?? null,
        live_mode: tokens.live_mode ?? null,
        scopes: parseScopeList(tokens.scope),
        token_expires_at: expiresAt,
        connected_at: now().toISOString(),
        disconnected_at: null,
        revoked_at: null,
        charges_disabled_at: null,
      };

      try {
        const latest = await ensureRecebeMpConfig(deps.store, consumed.clinic_id);
        const saved = await persist({
          store: deps.store,
          config: latest,
          clinicId: consumed.clinic_id,
          actorUserId: consumed.actor_user_id,
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
          publicConfig,
          connectionStatus: 'connected',
          requireLease: false,
          leaseOwner: null,
          nowIso: now().toISOString(),
        });
        return publicView(saved);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === RECEBE_MP_ACCOUNT_IN_USE_CODE) {
          const restoreStatus =
            previousUserId && config.connection_status !== 'disconnected'
              ? 'reconnect_required'
              : config.public_config.disconnected_at
                ? 'disconnected'
                : 'not_connected';
          await markStatus(consumed.clinic_id, restoreStatus);
          fail(RECEBE_MP_ACCOUNT_IN_USE_MESSAGE, 409, RECEBE_MP_ACCOUNT_IN_USE_CODE);
        }
        const current = await deps.store.getConfig(consumed.clinic_id, null);
        if (current?.connection_status !== 'disconnected' && current?.connection_status !== 'revoked') {
          await markStatus(consumed.clinic_id, 'reconnect_required');
        }
        fail(
          (error as Error).message || 'Falha ao persistir credenciais OAuth',
          500,
          'RECEBE_MP_PERSIST_FAILED',
        );
      }
    },

    async refreshIfNeeded(clinicId: string, opts?: { force?: boolean }): Promise<RecebeMpConnectionPublicView> {
      const owner = randomUUID();
      const startedAt = now();
      const leaseUntil = new Date(startedAt.getTime() + LEASE_MS).toISOString();
      const acquired = await deps.store.acquireRefreshLease(clinicId, owner, leaseUntil, startedAt.toISOString());
      if (!acquired) {
        const latest = await deps.store.getConfig(clinicId, null);
        if (!latest) fail('Conexão Mercado Pago ausente', 409, 'RECEBE_MP_NOT_CONNECTED');
        return publicView(latest);
      }

      try {
        const config = await deps.store.getConfig(clinicId, null);
        if (!config || !config.current_version_id) {
          fail('Conexão Mercado Pago ausente', 409, 'RECEBE_MP_NOT_CONNECTED');
        }
        if (
          config.connection_status === 'revoked' ||
          config.connection_status === 'disconnected' ||
          config.connection_status === 'reconnect_required' ||
          config.connection_status === 'verification_required'
        ) {
          fail('Conexão Mercado Pago indisponível', 409, 'RECEBE_MP_RECONNECT_REQUIRED');
        }
        if (!RENEWABLE_STATUSES.includes(config.connection_status)) {
          return publicView(config);
        }

        const shouldRenew =
          config.connection_status === 'renewal_required' ||
          !tokenStillValid(config, now().getTime()) ||
          (opts?.force === true && config.connection_status === 'charges_disabled');
        if (!shouldRenew) return publicView(config);

        const expectedVersionId = config.current_version_id;
        const expectedEpoch = config.connection_epoch;
        const pair = await loadTokenPair(deps.store, clinicId, expectedVersionId);
        const app = appConfig();
        let tokens;
        try {
          tokens = await deps.client.refreshTokens({
            clientId: app.clientId,
            clientSecret: app.clientSecret,
            refreshToken: pair.refreshToken,
            testToken: app.environment === 'test',
          });
        } catch (error) {
          const current = await deps.store.getConfig(clinicId, null);
          if (
            current &&
            current.connection_epoch === expectedEpoch &&
            current.current_version_id === expectedVersionId &&
            current.connection_status !== 'disconnected' &&
            current.connection_status !== 'revoked'
          ) {
            await markStatus(clinicId, 'reconnect_required');
          }
          fail(
            (error as Error).message || 'Renovação recusada',
            409,
            (error as { code?: string }).code || 'RECEBE_MP_REFRESH_FAILED',
          );
        }

        const afterRemote = await deps.store.getConfig(clinicId, null);
        if (
          !afterRemote ||
          afterRemote.connection_epoch !== expectedEpoch ||
          afterRemote.current_version_id !== expectedVersionId ||
          afterRemote.connection_status === 'disconnected' ||
          afterRemote.connection_status === 'revoked'
        ) {
          fail(
            'Renovação em andamento não pode sobrescrever reconexão ou desconexão posterior',
            409,
            'RECEBE_MP_STALE_WRITER',
          );
        }

        if (String(tokens.user_id) !== String(afterRemote.public_config.mp_user_id)) {
          await markStatus(clinicId, 'reconnect_required');
          await deps.store.deleteAllOauthSecrets(clinicId);
          fail('Renovação devolveu outra conta Mercado Pago', 409, 'RECEBE_MP_ACCOUNT_MISMATCH');
        }

        const keepChargesDisabled = afterRemote.connection_status === 'charges_disabled';
        const publicConfig: RecebeMpPublicConnection = {
          ...afterRemote.public_config,
          scopes: parseScopeList(tokens.scope || afterRemote.public_config.scopes),
          live_mode: tokens.live_mode ?? afterRemote.public_config.live_mode ?? null,
          token_expires_at: new Date(now().getTime() + Math.max(0, tokens.expires_in) * 1000).toISOString(),
        };

        try {
          const saved = await persist({
            store: deps.store,
            config: afterRemote,
            clinicId,
            actorUserId: null,
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token,
            publicConfig,
            connectionStatus: keepChargesDisabled ? 'charges_disabled' : 'connected',
            requireLease: true,
            leaseOwner: owner,
            nowIso: now().toISOString(),
          });
          return publicView(saved);
        } catch (error) {
          const current = await deps.store.getConfig(clinicId, null);
          const sameGeneration =
            current &&
            current.connection_epoch === expectedEpoch &&
            current.current_version_id === expectedVersionId &&
            current.connection_status !== 'disconnected' &&
            current.connection_status !== 'revoked';
          if (sameGeneration) {
            await markStatus(clinicId, 'reconnect_required');
            fail(
              'Renovação remota concluída, mas a persistência local falhou. Reconecte a conta.',
              500,
              'RECEBE_MP_ROTATION_PERSIST_FAILED',
            );
          }
          fail(
            (error as Error).message || 'Escritor obsoleto da renovação Mercado Pago',
            409,
            (error as { code?: string }).code || 'RECEBE_MP_STALE_WRITER',
          );
        }
      } finally {
        await deps.store.releaseRefreshLease(clinicId, owner);
      }
    },

    async deactivateCharges(clinicId: string): Promise<RecebeMpConnectionPublicView> {
      await assertClinicRecebeActive(clinicId);
      const config = await ensureRecebeMpConfig(deps.store, clinicId);
      if (!(await hasValidOauthCredentials(config)) && config.connection_status !== 'connected') {
        if (config.connection_status === 'disconnected' || config.connection_status === 'not_connected') {
          fail('Não há conexão Mercado Pago para desativar', 409, 'RECEBE_MP_NOT_CONNECTED');
        }
      }
      const pending = await deps.store.listPendingFinancialOperations(clinicId);
      const saved = await markStatus(
        clinicId,
        'charges_disabled',
        { charges_disabled_at: now().toISOString() },
        { manual_reconciliation_required: pending.length > 0 || config.manual_reconciliation_required },
      );
      const secrets = saved.current_version_id
        ? await deps.store.loadSecrets(clinicId, saved.current_version_id)
        : [];
      if (secrets.length < 2 && (await hasValidOauthCredentials(config))) {
        fail('Desativação não pode remover credenciais de conciliação', 500, 'RECEBE_MP_DEACTIVATE_SECRET_GUARD');
      }
      return publicView(saved);
    },

    async disconnectLocally(clinicId: string): Promise<RecebeMpConnectionPublicView> {
      return this.disconnectDefinitively(clinicId);
    },

    async disconnectDefinitively(clinicId: string): Promise<RecebeMpConnectionPublicView> {
      await assertClinicRecebeActive(clinicId);
      const pending = await deps.store.listPendingFinancialOperations(clinicId);
      if (pending.length > 0) {
        fail(
          'A desconexão definitiva está impedida enquanto houver operação financeira pendente que dependa das credenciais.',
          409,
          'RECEBE_MP_DISCONNECT_BLOCKED_PENDING_OPS',
        );
      }
      const historyBefore = await deps.store.listFinancialHistory(clinicId);
      await deps.store.deleteAllOauthSecrets(clinicId);
      const saved = await markStatus(
        clinicId,
        'disconnected',
        {
          disconnected_at: now().toISOString(),
          mp_user_id: null,
          nickname: null,
          token_expires_at: null,
        },
        {
          manual_reconciliation_required: false,
          verification_required: false,
        },
      );
      const remaining = await deps.store.listClinicOauthSecrets(clinicId);
      if (remaining.length > 0) {
        fail('Desconexão definitiva precisa remover os segredos OAuth de todas as versões', 500, 'RECEBE_MP_SECRET_WIPE_FAILED');
      }
      const historyAfter = await deps.store.listFinancialHistory(clinicId);
      if (historyAfter.length !== historyBefore.length) {
        fail('Desconexão não pode apagar histórico financeiro', 500, 'RECEBE_MP_HISTORY_GUARD');
      }
      return publicView(saved);
    },

    async applyProviderDeauthorization(input: {
      clinicId: string;
      userId: string;
      applicationId: string;
      notificationId?: string | null;
      eventAt?: string | null;
    }): Promise<RecebeMpConnectionPublicView> {
      return this.processConnectNotification({
        notificationId: input.notificationId || `legacy-deauth:${input.clinicId}:${input.userId}:${input.eventAt || now().toISOString()}`,
        action: 'application.deauthorized',
        userId: input.userId,
        applicationId: input.applicationId,
        eventAt: input.eventAt || now().toISOString(),
        clinicId: input.clinicId,
      });
    },

    async processConnectNotification(
      input: RecebeMpConnectNotification & { clinicId: string },
    ): Promise<RecebeMpConnectionPublicView> {
      const app = appConfig();
      if (String(input.applicationId) !== app.clientId) {
        fail('Notificação de outra aplicação', 403, 'RECEBE_MP_APPLICATION_MISMATCH');
      }
      const notificationId = String(input.notificationId || '').trim();
      const eventAt = String(input.eventAt || '').trim();
      const userId = String(input.userId || '').trim();
      if (!notificationId || !eventAt || !userId || Number.isNaN(Date.parse(eventAt))) {
        const config = await deps.store.getConfig(input.clinicId, null);
        if (!config) fail('Conexão Mercado Pago ausente', 404, 'RECEBE_MP_NOT_CONNECTED');
        const saved = await markStatus(input.clinicId, 'verification_required', {}, {
          verification_required: true,
        });
        return publicView(saved);
      }

      const existingEvent = await deps.store.findConnectEvent(notificationId);
      if (existingEvent) {
        return publicView(await deps.store.getConfig(input.clinicId, null));
      }

      const config = await deps.store.getConfig(input.clinicId, null);
      if (!config) fail('Conexão Mercado Pago ausente', 404, 'RECEBE_MP_NOT_CONNECTED');
      if (config.public_config.mp_user_id && config.public_config.mp_user_id !== userId) {
        fail('Revogação de outra conta', 403, 'RECEBE_MP_ACCOUNT_MISMATCH');
      }

      const connectedAt = config.public_config.connected_at;
      const lastEventAt = config.last_connect_event_at;
      const eventMs = Date.parse(eventAt);
      const connectedMs = connectedAt ? Date.parse(connectedAt) : NaN;
      const lastEventMs = lastEventAt ? Date.parse(lastEventAt) : NaN;
      const staleAgainstConnection = Number.isFinite(connectedMs) && eventMs < connectedMs;
      const ambiguousAgainstConnection = Number.isFinite(connectedMs) && eventMs === connectedMs;
      const staleAgainstLastEvent = Number.isFinite(lastEventMs) && eventMs < lastEventMs;
      const ambiguousAgainstLastEvent = Number.isFinite(lastEventMs) && eventMs === lastEventMs;

      if (input.action === 'application.authorized') {
        const valid = await hasValidOauthCredentials(config);
        await deps.store.insertConnectEvent({
          notification_id: notificationId,
          clinic_id: input.clinicId,
          action: input.action,
          mp_user_id: userId,
          application_id: String(input.applicationId),
          event_at: eventAt,
          outcome: valid ? 'ignored_authorized_already_connected' : 'authorized_without_credentials',
        });
        if (!valid && config.connection_status !== 'connected') {
          const saved = await markStatus(input.clinicId, 'verification_required', {}, { verification_required: true });
          return publicView(saved);
        }
        return publicView(config);
      }

      if (input.action !== 'application.deauthorized') {
        await deps.store.insertConnectEvent({
          notification_id: notificationId,
          clinic_id: input.clinicId,
          action: input.action,
          mp_user_id: userId,
          application_id: String(input.applicationId),
          event_at: eventAt,
          outcome: 'verification_required',
        });
        const saved = await markStatus(input.clinicId, 'verification_required', {}, { verification_required: true });
        return publicView(saved);
      }

      if (ambiguousAgainstConnection || ambiguousAgainstLastEvent) {
        await deps.store.insertConnectEvent({
          notification_id: notificationId,
          clinic_id: input.clinicId,
          action: input.action,
          mp_user_id: userId,
          application_id: String(input.applicationId),
          event_at: eventAt,
          outcome: 'verification_required',
        });
        const saved = await markStatus(input.clinicId, 'verification_required', {}, { verification_required: true });
        return publicView(saved);
      }

      if (staleAgainstConnection || staleAgainstLastEvent) {
        await deps.store.insertConnectEvent({
          notification_id: notificationId,
          clinic_id: input.clinicId,
          action: input.action,
          mp_user_id: userId,
          application_id: String(input.applicationId),
          event_at: eventAt,
          outcome: 'ignored_stale',
        });
        return publicView(config);
      }

      const pending = await deps.store.listPendingFinancialOperations(input.clinicId);
      await deps.store.deleteAllOauthSecrets(input.clinicId);
      const saved = await markStatus(
        input.clinicId,
        'revoked',
        { revoked_at: now().toISOString() },
        {
          last_connect_event_id: notificationId,
          last_connect_event_at: eventAt,
          manual_reconciliation_required: pending.length > 0,
          verification_required: false,
        },
      );
      await deps.store.insertConnectEvent({
        notification_id: notificationId,
        clinic_id: input.clinicId,
        action: input.action,
        mp_user_id: userId,
        application_id: String(input.applicationId),
        event_at: eventAt,
        outcome: 'revoked',
      });
      return publicView(saved);
    },

    async findClinicIdByMercadoPagoUser(userId: string): Promise<string | null> {
      return deps.store.findClinicIdByUserId(userId);
    },

    async markRenewalRequired(clinicId: string): Promise<void> {
      const config = await deps.store.getConfig(clinicId, null);
      if (!config || (config.connection_status !== 'connected' && config.connection_status !== 'charges_disabled')) {
        return;
      }
      await markStatus(clinicId, 'renewal_required');
    },
  };
}
