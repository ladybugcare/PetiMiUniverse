import { createHash, createHmac } from 'node:crypto';
import { getTutorPaymentProvider } from '../providers/getTutorPaymentProvider.js';
import { createRecebeMercadoPagoConnectionService } from '../recebeMercadoPagoConnectionService.js';
import { createMemoryRecebeMercadoPagoStore } from '../recebeMercadoPagoStore.js';
import type {
  MercadoPagoTokenResponse,
  RecebeMercadoPagoOAuthClient,
} from '../recebeMercadoPagoOAuthClient.js';
import { createHttpRecebeMercadoPagoOAuthClient } from '../recebeMercadoPagoOAuthClient.js';
import {
  assertNoBillingCredentialFallback,
  readRecebeMercadoPagoAppConfig,
} from '../recebeMercadoPagoAppConfig.js';
import { evaluateRecebeMercadoPagoOAuthFeatureFlag } from '../recebeMercadoPagoOAuthFlag.js';
import { hashRecebeMercadoPagoState, pkceChallengeFromVerifier } from '../recebeMercadoPagoPkce.js';
import {
  isValidRecebeMercadoPagoSignature,
  readRecebeMercadoPagoWebhookSecret,
} from '../recebeMercadoPagoConnectWebhook.js';
import { decryptRecebeSecret } from '../recebeSecrets.js';
import { mercadoPagoAccessToken } from '../../hubMercadoPago.js';

const CLINIC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLINIC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_A = '11111111-1111-4111-8111-111111111111';
const ACCESS = 'oauth-access-token-clinic-a-not-real';
const REFRESH = 'oauth-refresh-token-clinic-a-not-real';
const ACCESS_2 = 'oauth-access-token-rotated-not-real';
const REFRESH_2 = 'oauth-refresh-token-rotated-not-real';

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    HUB_RECEBE_ENABLED: 'true',
    HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED: 'true',
    HUB_RECEBE_MERCADOPAGO_ENABLED: 'false',
    HUB_RECEBE_MP_CLIENT_ID: '2248348805013639',
    HUB_RECEBE_MP_CLIENT_SECRET: 'recebe-mp-client-secret-not-real',
    HUB_RECEBE_MP_REDIRECT_URI: 'https://api.example.test/api/public/recebe/mercadopago/oauth/callback',
    HUB_RECEBE_MP_ENVIRONMENT: 'test',
    HUB_RECEBE_MP_WEBHOOK_SECRET: 'recebe-webhook-secret-not-real',
    HUB_TUTOR_PAYMENT_SECRETS_KEK: 'test-kek-recebe-secrets-32chars-min!!',
    HUB_TUTOR_PAYMENT_SECRETS_KEK_ID: 'test-v1',
    MERCADOPAGO_ACCESS_TOKEN: 'billing-access-token-must-not-be-used',
    MERCADOPAGO_WEBHOOK_SECRET: 'billing-webhook-secret-must-not-be-used',
    ...overrides,
  };
}

function token(partial: Partial<MercadoPagoTokenResponse> = {}): MercadoPagoTokenResponse {
  return {
    access_token: ACCESS,
    refresh_token: REFRESH,
    expires_in: 180 * 24 * 60 * 60,
    scope: 'offline_access read write',
    user_id: 3818300685,
    live_mode: false,
    ...partial,
  };
}

function mockClient(opts?: {
  exchange?: (input: { codeVerifier: string; clientSecret: string }) => Promise<MercadoPagoTokenResponse>;
  refresh?: (input: { refreshToken: string; clientSecret: string }) => Promise<MercadoPagoTokenResponse>;
  identity?: { id: number; nickname: string; site_id: string };
  delayRefreshMs?: number;
}): RecebeMercadoPagoOAuthClient & { refreshCalls: number; exchangeCalls: number; secretsSeen: string[] } {
  const state = { refreshCalls: 0, exchangeCalls: 0, secretsSeen: [] as string[] };
  return {
    get refreshCalls() {
      return state.refreshCalls;
    },
    get exchangeCalls() {
      return state.exchangeCalls;
    },
    get secretsSeen() {
      return state.secretsSeen;
    },
    async exchangeAuthorizationCode(input) {
      state.exchangeCalls += 1;
      state.secretsSeen.push(input.clientSecret);
      if (opts?.exchange) return opts.exchange(input);
      if (!input.codeVerifier || input.codeVerifier.length < 43) {
        throw Object.assign(new Error('PKCE inválido'), { code: 'RECEBE_MP_PKCE_INVALID' });
      }
      return token();
    },
    async refreshTokens(input) {
      state.refreshCalls += 1;
      state.secretsSeen.push(input.clientSecret, input.refreshToken);
      if (opts?.delayRefreshMs) await new Promise((resolve) => setTimeout(resolve, opts.delayRefreshMs));
      if (opts?.refresh) return opts.refresh(input);
      return token({ access_token: ACCESS_2, refresh_token: REFRESH_2, expires_in: 180 * 24 * 60 * 60 });
    },
    async getCurrentUser() {
      return opts?.identity ?? { id: 3818300685, nickname: 'TESTSELLER', site_id: 'MLB' };
    },
  };
}

function harness(opts?: Parameters<typeof mockClient>[0] & { persistFails?: boolean; now?: Date; clock?: { current: Date } }) {
  const store = createMemoryRecebeMercadoPagoStore();
  const client = mockClient(opts);
  const service = createRecebeMercadoPagoConnectionService({
    store,
    client,
    env: env(),
    now: () => opts?.clock?.current ?? opts?.now ?? new Date('2026-12-22T18:00:00.000Z'),
    getGrant: async () => ({ status: 'active' }),
    persistTokensImpl: opts?.persistFails
      ? async () => {
          throw new Error('persistencia local indisponivel');
        }
      : undefined,
  });
  return { store, client, service };
}

async function connect(service: ReturnType<typeof harness>['service'], clinicId = CLINIC_A) {
  const started = await service.startAuthorization({ clinicId, actorUserId: USER_A });
  const url = new URL(started.authorization_url);
  const view = await service.completeCallback({
    code: 'auth-code-not-real',
    state: url.searchParams.get('state'),
  });
  return { started, url, view };
}

describe('A2 OAuth e credenciais Mercado Pago', () => {
  const logs: string[] = [];
  const original = { ...process.env };

  beforeAll(() => {
    Object.assign(process.env, env());
    jest.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.map(String).join(' '));
    });
    jest.spyOn(console, 'warn').mockImplementation((...args) => {
      logs.push(args.map(String).join(' '));
    });
    jest.spyOn(console, 'error').mockImplementation((...args) => {
      logs.push(args.map(String).join(' '));
    });
  });

  afterAll(() => {
    process.env = original;
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    logs.length = 0;
  });

  it('OAuth flag é fail-closed e independente da flag de cobrança', () => {
    expect(evaluateRecebeMercadoPagoOAuthFeatureFlag({}).enabled).toBe(false);
    expect(evaluateRecebeMercadoPagoOAuthFeatureFlag({ HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED: 'true' }).enabled).toBe(
      true,
    );
    expect(
      evaluateRecebeMercadoPagoOAuthFeatureFlag({
        HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED: 'true',
        HUB_RECEBE_MERCADOPAGO_ENABLED: 'false',
      }).enabled,
    ).toBe(true);
  });

  it('OAuth válido conecta sem devolver credencial', async () => {
    const { service, url, view } = await (async () => {
      const h = harness();
      const connected = await connect(h.service);
      return { ...h, ...connected };
    })();
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toContain('offline_access');
    expect(view.status).toBe('connected');
    expect(view.charges_available).toBe(false);
    expect(view.user_id_suffix).toBe('0685');
    expect(JSON.stringify(view)).not.toContain(ACCESS);
    expect(JSON.stringify(view)).not.toContain(REFRESH);
    expect(await service.getPublicConnection(CLINIC_A)).toEqual(view);
  });

  it('OAuth inválido, state adulterado, expirado ou reutilizado são recusados', async () => {
    const { service } = harness();
    await expect(service.completeCallback({ code: 'x', state: 'state-adulterado' })).rejects.toMatchObject({
      code: 'RECEBE_MP_STATE_INVALID',
    });

    const started = await service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A });
    const state = new URL(started.authorization_url).searchParams.get('state') as string;
    await service.completeCallback({ code: 'auth-code-not-real', state });
    await expect(service.completeCallback({ code: 'auth-code-not-real', state })).rejects.toMatchObject({
      code: 'RECEBE_MP_STATE_REUSED',
    });

    const expired = harness({ now: new Date('2026-12-22T18:00:00.000Z') });
    const pending = await expired.service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A });
    const expiredService = createRecebeMercadoPagoConnectionService({
      store: expired.store,
      client: expired.client,
      env: env(),
      now: () => new Date('2026-12-22T18:11:00.000Z'),
      getGrant: async () => ({ status: 'active' }),
    });
    await expect(
      expiredService.completeCallback({
        code: 'auth-code-not-real',
        state: new URL(pending.authorization_url).searchParams.get('state'),
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_MP_STATE_EXPIRED' });
  });

  it('PKCE inválido recusa a troca', async () => {
    const { service } = harness({
      exchange: async () => {
        throw Object.assign(new Error('invalid_grant pkce'), { code: 'RECEBE_MP_PKCE_INVALID' });
      },
    });
    const started = await service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A });
    await expect(
      service.completeCallback({
        code: 'auth-code-not-real',
        state: new URL(started.authorization_url).searchParams.get('state'),
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_MP_PKCE_INVALID' });
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('not_connected');
  });

  it('callback duplicado não troca o código de novo', async () => {
    const h = harness();
    const { url } = await connect(h.service);
    await expect(
      h.service.completeCallback({ code: 'auth-code-not-real', state: url.searchParams.get('state') }),
    ).rejects.toMatchObject({ code: 'RECEBE_MP_STATE_REUSED' });
    expect(h.client.exchangeCalls).toBe(1);
  });

  it('bloqueia troca de estabelecimento e isola clínicas', async () => {
    const h = harness();
    const started = await h.service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A });
    const state = new URL(started.authorization_url).searchParams.get('state');
    await expect(
      h.service.completeCallback({
        code: 'auth-code-not-real',
        state,
        expectedClinicId: CLINIC_B,
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_MP_CLINIC_MISMATCH' });

    await connect(h.service, CLINIC_A);
    expect((await h.service.getPublicConnection(CLINIC_B)).status).toBe('not_connected');
    const configA = await h.store.getConfig(CLINIC_A);
    const secretsA = await h.store.loadSecrets(CLINIC_A, String(configA?.current_version_id));
    expect(secretsA.every((item) => item.clinic_id === CLINIC_A)).toBe(true);
    expect(await h.store.loadSecrets(CLINIC_B, String(configA?.current_version_id))).toEqual([]);
    expect(decryptRecebeSecret(secretsA.find((item) => item.purpose === 'oauth_access_token')!)).toBe(ACCESS);
  });

  it('renovação concorrente usa um único refresh remoto', async () => {
    const h = harness({ delayRefreshMs: 40 });
    await connect(h.service);
    await h.service.markRenewalRequired(CLINIC_A);
    const [first, second] = await Promise.all([
      h.service.refreshIfNeeded(CLINIC_A, { force: true }),
      h.service.refreshIfNeeded(CLINIC_A, { force: true }),
    ]);
    expect(h.client.refreshCalls).toBe(1);
    expect(first.charges_available).toBe(false);
    expect(second.status === 'connected' || second.status === 'renewal_required').toBe(true);
    const config = await h.store.getConfig(CLINIC_A);
    const secrets = await h.store.loadSecrets(CLINIC_A, String(config?.current_version_id));
    const refresh = decryptRecebeSecret(secrets.find((item) => item.purpose === 'oauth_refresh_token')!);
    expect(refresh).toBe(REFRESH_2);
  });

  it('falha após rotação remota marca reconexão necessária', async () => {
    const store = createMemoryRecebeMercadoPagoStore();
    const client = mockClient();
    const connected = createRecebeMercadoPagoConnectionService({
      store,
      client,
      env: env(),
      now: () => new Date('2026-12-22T18:00:00.000Z'),
      getGrant: async () => ({ status: 'active' }),
    });
    await connect(connected);
    await connected.markRenewalRequired(CLINIC_A);
    const failing = createRecebeMercadoPagoConnectionService({
      store,
      client,
      env: env(),
      now: () => new Date('2026-12-22T18:00:00.000Z'),
      getGrant: async () => ({ status: 'active' }),
      persistTokensImpl: async () => {
        throw new Error('disk full');
      },
    });
    await expect(failing.refreshIfNeeded(CLINIC_A, { force: true })).rejects.toMatchObject({
      code: 'RECEBE_MP_ROTATION_PERSIST_FAILED',
    });
    expect((await failing.getPublicConnection(CLINIC_A)).status).toBe('reconnect_required');
  });

  it('desconexão local e revogação do provedor preservam histórico e permitem reconectar', async () => {
    const h = harness();
    h.store.seedFinancialHistory(CLINIC_A, ['intent-1', 'txn-1']);
    await connect(h.service);
    const disconnected = await h.service.disconnectLocally(CLINIC_A);
    expect(disconnected.status).toBe('disconnected');
    expect(await h.store.listFinancialHistory(CLINIC_A)).toHaveLength(2);
    const afterDisconnect = await h.store.getConfig(CLINIC_A);
    expect(await h.store.loadSecrets(CLINIC_A, String(afterDisconnect?.current_version_id))).toEqual([]);

    const reconnected = await connect(h.service);
    expect(reconnected.view.status).toBe('connected');

    const revoked = await h.service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-revoke-1',
      action: 'application.deauthorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '2026-12-22T18:05:00.000Z',
    });
    expect(revoked.status).toBe('revoked');
    expect(await h.store.listFinancialHistory(CLINIC_A)).toHaveLength(2);
    const again = await connect(h.service);
    expect(again.view.status).toBe('connected');
  });

  it('não registra credenciais em logs nem aceita fallback do billing', async () => {
    const h = harness();
    const { view } = await connect(h.service);
    const serializedLogs = logs.join('\n');
    expect(serializedLogs).not.toContain(ACCESS);
    expect(serializedLogs).not.toContain(REFRESH);
    expect(JSON.stringify(view)).not.toContain(ACCESS);
    expect(() =>
      readRecebeMercadoPagoAppConfig(
        env({
          HUB_RECEBE_MP_CLIENT_ID: '',
          HUB_RECEBE_MP_CLIENT_SECRET: '',
        }),
      ),
    ).toThrow(/HUB_RECEBE_MP_CLIENT_ID/);
    expect(() =>
      assertNoBillingCredentialFallback(
        env({
          HUB_RECEBE_MP_CLIENT_ID: '',
          HUB_RECEBE_MP_CLIENT_SECRET: '',
        }),
      ),
    ).toThrow(/billing/);
    expect(() =>
      readRecebeMercadoPagoWebhookSecret(
        env({
          HUB_RECEBE_MP_WEBHOOK_SECRET: 'billing-webhook-secret-must-not-be-used',
        }),
      ),
    ).toThrow(/billing/);
    expect(mercadoPagoAccessToken()).toBe('billing-access-token-must-not-be-used');
    expect(h.client.secretsSeen).not.toContain('billing-access-token-must-not-be-used');
    expect(() => createHttpRecebeMercadoPagoOAuthClient()).toThrow(/bloqueado em teste/);
  });

  it('mesmo conectado, Mercado Pago não cria cobrança', async () => {
    const h = harness();
    await connect(h.service);
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    expect(() => getTutorPaymentProvider('mercadopago')).toThrow(/confirmação e a conciliação/);
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'false';
    expect(() => getTutorPaymentProvider('mercadopago')).toThrow(/não está habilitado/);
  });

  it('state é guardado só como hash e o verifier PKCE confere com S256', async () => {
    const h = harness();
    const started = await h.service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A });
    const url = new URL(started.authorization_url);
    const state = url.searchParams.get('state') as string;
    const stored = await h.store.findState(hashRecebeMercadoPagoState(state));
    expect(stored?.state_hash).toBe(createHash('sha256').update(state).digest('hex'));
    expect(JSON.stringify(stored)).not.toContain(state);
    const verifier = decryptRecebeSecret(stored!.verifier);
    expect(pkceChallengeFromVerifier(verifier)).toBe(url.searchParams.get('code_challenge'));
  });

  it('consumo concorrente do mesmo state troca o código uma única vez', async () => {
    const h = harness();
    const started = await h.service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A });
    const state = new URL(started.authorization_url).searchParams.get('state');
    const results = await Promise.allSettled([
      h.service.completeCallback({ code: 'auth-code-not-real', state }),
      h.service.completeCallback({ code: 'auth-code-not-real', state }),
    ]);
    const fulfilled = results.filter((item) => item.status === 'fulfilled');
    const rejected = results.filter((item) => item.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(h.client.exchangeCalls).toBe(1);
  });

  it('depois do lease, a renovação relê a versão vigente e não reutiliza o refresh antigo', async () => {
    const inner = createMemoryRecebeMercadoPagoStore();
    const staleBeforeLease = { current: null as Awaited<ReturnType<typeof inner.getConfig>> };
    const store = {
      ...inner,
      async acquireRefreshLease(clinicId: string, owner: string, untilIso: string, nowIso: string) {
        staleBeforeLease.current = await inner.getConfig(clinicId, null);
        return inner.acquireRefreshLease(clinicId, owner, untilIso, nowIso);
      },
    };
    const client = mockClient({
      delayRefreshMs: 30,
      refresh: async (input) => {
        if (input.refreshToken === REFRESH && client.refreshCalls > 1) {
          throw Object.assign(new Error('refresh antigo reutilizado'), { code: 'RECEBE_MP_REFRESH_FAILED' });
        }
        return token({ access_token: ACCESS_2, refresh_token: REFRESH_2 });
      },
    });
    const service = createRecebeMercadoPagoConnectionService({
      store,
      client,
      env: env(),
      now: () => new Date('2026-12-22T18:00:00.000Z'),
      getGrant: async () => ({ status: 'active' }),
    });
    await connect(service);
    await service.markRenewalRequired(CLINIC_A);
    const first = service.refreshIfNeeded(CLINIC_A);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = service.refreshIfNeeded(CLINIC_A);
    await Promise.all([first, second]);
    expect(staleBeforeLease.current?.public_config.mp_user_id).toBe('3818300685');
    expect(client.refreshCalls).toBe(1);
    expect(client.secretsSeen.filter((item) => item === REFRESH)).toHaveLength(1);
    const config = await inner.getConfig(CLINIC_A);
    const secrets = await inner.loadSecrets(CLINIC_A, String(config?.current_version_id));
    expect(decryptRecebeSecret(secrets.find((item) => item.purpose === 'oauth_refresh_token')!)).toBe(REFRESH_2);
  });

  it('desativação com cobrança pendente preserva credenciais e a desconexão definitiva é impedida', async () => {
    const h = harness();
    h.store.seedFinancialHistory(CLINIC_A, ['intent-open-1'], ['intent-open-1']);
    await connect(h.service);
    const before = await h.store.getConfig(CLINIC_A);
    const deactivated = await h.service.deactivateCharges(CLINIC_A);
    expect(deactivated.status).toBe('charges_disabled');
    expect(deactivated.charges_available).toBe(false);
    expect(deactivated.manual_reconciliation_required).toBe(true);
    expect(await h.store.loadSecrets(CLINIC_A, String(before?.current_version_id))).toHaveLength(2);
    await expect(h.service.disconnectDefinitively(CLINIC_A)).rejects.toMatchObject({
      code: 'RECEBE_MP_DISCONNECT_BLOCKED_PENDING_OPS',
    });
    expect((await h.service.getPublicConnection(CLINIC_A)).status).toBe('charges_disabled');
    expect(await h.store.listFinancialHistory(CLINIC_A)).toEqual([{ id: 'intent-open-1', pending: true }]);
  });

  it('desconexão definitiva remove segredos de todas as versões e preserva o histórico', async () => {
    const h = harness();
    h.store.seedFinancialHistory(CLINIC_A, ['intent-paid-1']);
    await connect(h.service);
    const first = await h.store.getConfig(CLINIC_A);
    await h.store.saveSecrets({
      clinicId: CLINIC_A,
      configVersionId: '99999999-9999-4999-8999-999999999999',
      secrets: [
        {
          purpose: 'oauth_access_token',
          blob: {
            crypto_version: 'v1_aes_256_gcm_envelope',
            kek_key_id: 'test-v1',
            nonce_b64: 'YQ==',
            auth_tag_b64: 'Yg==',
            ciphertext_b64: 'Yw==',
            aad: 'historic',
            api_key_last4: '1234',
          },
        },
      ],
    });
    expect((await h.store.listClinicOauthSecrets(CLINIC_A)).length).toBeGreaterThan(2);
    await h.service.disconnectDefinitively(CLINIC_A);
    expect(await h.store.listClinicOauthSecrets(CLINIC_A)).toEqual([]);
    expect(await h.store.loadSecrets(CLINIC_A, String(first?.current_version_id))).toEqual([]);
    expect(await h.store.listFinancialHistory(CLINIC_A)).toEqual([{ id: 'intent-paid-1', pending: false }]);
    expect((await h.service.getPublicConnection(CLINIC_A)).status).toBe('disconnected');
  });

  it('revogação atrasada depois da reconexão não derruba a conexão nova', async () => {
    const h = harness();
    await connect(h.service);
    await h.service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-old-1',
      action: 'application.deauthorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '2026-12-22T18:01:00.000Z',
    });
    const reconnectClock = harness({ now: new Date('2026-12-22T19:00:00.000Z') });
    const service = createRecebeMercadoPagoConnectionService({
      store: h.store,
      client: reconnectClock.client,
      env: env(),
      now: () => new Date('2026-12-22T19:00:00.000Z'),
      getGrant: async () => ({ status: 'active' }),
    });
    await connect(service);
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('connected');
    await service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-old-2',
      action: 'application.deauthorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '2026-12-22T18:30:00.000Z',
    });
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('connected');
    await service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-old-2',
      action: 'application.deauthorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '2026-12-22T18:30:00.000Z',
    });
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('connected');
  });

  it('expiração do lease durante a chamada externa impede persistência e exige reconexão', async () => {
    const clock = { current: new Date('2026-12-22T18:00:00.000Z') };
    const h = harness({
      clock,
      refresh: async () => {
        clock.current = new Date('2026-12-22T18:00:31.000Z');
        return token({ access_token: ACCESS_2, refresh_token: REFRESH_2 });
      },
    });
    await connect(h.service);
    await h.service.markRenewalRequired(CLINIC_A);
    await expect(h.service.refreshIfNeeded(CLINIC_A, { force: true })).rejects.toMatchObject({
      code: 'RECEBE_MP_ROTATION_PERSIST_FAILED',
    });
    expect((await h.service.getPublicConnection(CLINIC_A)).status).toBe('reconnect_required');
  });

  it('escritor obsoleto não sobrescreve a versão vigente', async () => {
    const inner = createMemoryRecebeMercadoPagoStore();
    let sabotage = false;
    const store = {
      ...inner,
      async rotateCredentials(input: Parameters<typeof inner.rotateCredentials>[0]) {
        if (sabotage) {
          const current = await inner.getConfig(input.clinicId, null);
          if (current) {
            await inner.upsertConfig({ ...current, connection_epoch: current.connection_epoch + 1 });
          }
        }
        return inner.rotateCredentials(input);
      },
    };
    const client = mockClient();
    const service = createRecebeMercadoPagoConnectionService({
      store,
      client,
      env: env(),
      now: () => new Date('2026-12-22T18:00:00.000Z'),
      getGrant: async () => ({ status: 'active' }),
    });
    await connect(service);
    await service.markRenewalRequired(CLINIC_A);
    sabotage = true;
    const before = await inner.getConfig(CLINIC_A);
    await expect(service.refreshIfNeeded(CLINIC_A, { force: true })).rejects.toMatchObject({
      code: 'RECEBE_MP_STALE_WRITER',
    });
    const after = await inner.getConfig(CLINIC_A);
    expect(after?.current_version_id).toBe(before?.current_version_id);
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('renewal_required');
  });

  it('reconexão durante renovação impede a sobrescrita da conexão nova', async () => {
    const h = harness({ delayRefreshMs: 40 });
    await connect(h.service);
    await h.service.markRenewalRequired(CLINIC_A);
    const renewal = h.service.refreshIfNeeded(CLINIC_A, { force: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const reconnected = await connect(h.service);
    await expect(renewal).rejects.toMatchObject({ code: 'RECEBE_MP_STALE_WRITER' });
    expect(reconnected.view.status).toBe('connected');
    expect((await h.service.getPublicConnection(CLINIC_A)).status).toBe('connected');
    const config = await h.store.getConfig(CLINIC_A);
    const secrets = await h.store.loadSecrets(CLINIC_A, String(config?.current_version_id));
    expect(decryptRecebeSecret(secrets.find((item) => item.purpose === 'oauth_refresh_token')!)).toBe(REFRESH);
  });

  it('desconexão durante renovação não restaura credenciais', async () => {
    const h = harness({ delayRefreshMs: 40 });
    await connect(h.service);
    await h.service.markRenewalRequired(CLINIC_A);
    const renewal = h.service.refreshIfNeeded(CLINIC_A, { force: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
    await h.service.disconnectDefinitively(CLINIC_A);
    await expect(renewal).rejects.toMatchObject({ code: 'RECEBE_MP_STALE_WRITER' });
    expect((await h.service.getPublicConnection(CLINIC_A)).status).toBe('disconnected');
    expect(await h.store.listClinicOauthSecrets(CLINIC_A)).toEqual([]);
  });

  it('application.authorized isolado não marca a conta como conectada sem credenciais OAuth', async () => {
    const h = harness();
    await h.service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A });
    const view = await h.service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-auth-1',
      action: 'application.authorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '2026-12-22T18:00:00.000Z',
    });
    expect(view.status).not.toBe('connected');
    expect(view.status).toBe('verification_required');
  });

  it('evento sem data confiável encaminha para verificação sem presumir revogação', async () => {
    const h = harness();
    await connect(h.service);
    const view = await h.service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-sem-data',
      action: 'application.deauthorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '',
    });
    expect(view.status).toBe('verification_required');
    const config = await h.store.getConfig(CLINIC_A);
    expect(await h.store.loadSecrets(CLINIC_A, String(config?.current_version_id))).toHaveLength(2);
  });

  it('persistência recusa token em texto puro', async () => {
    const h = harness();
    await connect(h.service);
    const config = await h.store.getConfig(CLINIC_A);
    await expect(
      h.store.rotateCredentials({
        clinicId: CLINIC_A,
        configId: String(config?.id),
        newVersionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
        expectedVersionId: config?.current_version_id ?? null,
        expectedEpoch: Number(config?.connection_epoch),
        leaseOwner: null,
        requireLease: false,
        publicConfig: config?.public_config || {},
        connectionStatus: 'connected',
        actorUserId: null,
        access: {
          crypto_version: 'v1_aes_256_gcm_envelope',
          kek_key_id: 'test-v1',
          nonce_b64: 'YQ==',
          auth_tag_b64: 'Yg==',
          ciphertext_b64: ACCESS,
          aad: 'plain',
          api_key_last4: 'real',
        },
        refresh: {
          crypto_version: 'v1_aes_256_gcm_envelope',
          kek_key_id: 'test-v1',
          nonce_b64: 'YQ==',
          auth_tag_b64: 'Yg==',
          ciphertext_b64: REFRESH,
          aad: 'plain',
          api_key_last4: 'real',
        },
        nowIso: '2026-12-22T18:00:00.000Z',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_MP_RPC_CIPHERTEXT_REQUIRED' });
  });

  it('HMAC do webhook Recebe não aceita o segredo do billing', () => {
    const secret = 'recebe-webhook-secret-not-real';
    const ts = '1700000000';
    const dataId = '123';
    const requestId = 'req-1';
    const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
    const signature = createHmac('sha256', secret).update(manifest).digest('hex');
    expect(
      isValidRecebeMercadoPagoSignature({
        signatureHeader: `ts=${ts},v1=${signature}`,
        requestId,
        dataId,
        secret,
      }),
    ).toBe(true);
    expect(
      isValidRecebeMercadoPagoSignature({
        signatureHeader: `ts=${ts},v1=${signature}`,
        requestId,
        dataId,
        secret: 'billing-webhook-secret-must-not-be-used',
      }),
    ).toBe(false);
  });
});
