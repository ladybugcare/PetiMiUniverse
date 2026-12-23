import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  createRecebeMercadoPagoConnectionService,
  unavailableRecebeMpConnectionView,
} from '../recebeMercadoPagoConnectionService.js';
import { createMemoryRecebeMercadoPagoStore } from '../recebeMercadoPagoStore.js';
import type { MercadoPagoTokenResponse, RecebeMercadoPagoOAuthClient } from '../recebeMercadoPagoOAuthClient.js';
import { getTutorPaymentProvider } from '../providers/getTutorPaymentProvider.js';

const CLINIC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLINIC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_A = '11111111-1111-4111-8111-111111111111';
const ACCESS = 'oauth-access-token-clinic-a-not-real';
const REFRESH = 'oauth-refresh-token-clinic-a-not-real';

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
    ...overrides,
  };
}

function token(): MercadoPagoTokenResponse {
  return {
    access_token: ACCESS,
    refresh_token: REFRESH,
    expires_in: 180 * 24 * 60 * 60,
    scope: 'offline_access read write',
    user_id: 3818300685,
    live_mode: false,
  };
}

function mockClient(): RecebeMercadoPagoOAuthClient {
  return {
    async exchangeAuthorizationCode() {
      return token();
    },
    async refreshTokens() {
      return token();
    },
    async getCurrentUser() {
      return { id: 3818300685, nickname: 'CLINICAEXEMPLO', site_id: 'MLB' };
    },
  };
}

function harness(
  customEnv: NodeJS.ProcessEnv = env(),
  extras: {
    getGrant?: (clinicId: string) => Promise<{ status: string } | null>;
    client?: RecebeMercadoPagoOAuthClient;
  } = {},
) {
  const store = createMemoryRecebeMercadoPagoStore();
  const service = createRecebeMercadoPagoConnectionService({
    store,
    client: extras.client ?? mockClient(),
    env: customEnv,
    now: () => new Date('2026-12-22T18:00:00.000Z'),
    getGrant: extras.getGrant ?? (async () => ({ status: 'active' })),
  });
  return { store, service };
}

async function connect(service: ReturnType<typeof harness>['service'], clinicId = CLINIC_A) {
  const started = await service.startAuthorization({ clinicId, actorUserId: USER_A });
  return service.completeCallback({
    code: 'auth-code-not-real',
    state: new URL(started.authorization_url).searchParams.get('state'),
  });
}

describe('A3 conexão Mercado Pago e isolamento', () => {
  const original = { ...process.env };

  beforeAll(() => {
    Object.assign(process.env, env());
  });

  afterAll(() => {
    process.env = original;
  });

  it('conexão bem-sucedida devolve só identificação segura da conta', async () => {
    const { service } = harness();
    const view = await connect(service);
    expect(view.status).toBe('connected');
    expect(view.account_nickname).toBe('CLINICAEXEMPLO');
    expect(view.user_id_suffix).toBe('0685');
    expect(view.charges_available).toBe(false);
    expect(view).not.toHaveProperty('live_mode');
    expect(view).not.toHaveProperty('scopes');
    expect(view).not.toHaveProperty('connected_at');
    expect(JSON.stringify(view)).not.toContain(ACCESS);
    expect(JSON.stringify(view)).not.toContain(REFRESH);
    expect(JSON.stringify(view)).not.toContain('3818300685');
  });

  it('autorização cancelada e callback incompleto não conectam a conta', async () => {
    const { service } = harness();
    await expect(service.completeCallback({ error: 'access_denied', state: 'x' })).rejects.toMatchObject({
      code: 'RECEBE_MP_OAUTH_DENIED',
    });
    await expect(service.completeCallback({ code: null, state: null })).rejects.toMatchObject({
      code: 'RECEBE_MP_OAUTH_CALLBACK_INVALID',
    });
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('not_connected');
  });

  it('reconexão, revogação e verificação necessária ficam visíveis sem credencial', async () => {
    const { service } = harness();
    await connect(service);
    await service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-a3-revoke',
      action: 'application.deauthorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '2026-12-22T18:05:00.000Z',
    });
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('revoked');
    const again = await connect(service);
    expect(again.status).toBe('connected');
    await service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-a3-verify',
      action: 'application.deauthorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '',
    });
    const verifying = await service.getPublicConnection(CLINIC_A);
    expect(verifying.status).toBe('verification_required');
    expect(JSON.stringify(verifying)).not.toContain(ACCESS);
  });

  it('desativação com cobrança pendente preserva a conexão e a desconexão fica bloqueada', async () => {
    const { store, service } = harness();
    store.seedFinancialHistory(CLINIC_A, ['intent-open-a3'], ['intent-open-a3']);
    await connect(service);
    const deactivated = await service.deactivateCharges(CLINIC_A);
    expect(deactivated.status).toBe('charges_disabled');
    const view = await service.getPublicConnection(CLINIC_A);
    expect(view.pending_operations).toBe(true);
    expect(view.disconnect_blocked).toBe(true);
    await expect(service.disconnectDefinitively(CLINIC_A)).rejects.toMatchObject({
      code: 'RECEBE_MP_DISCONNECT_BLOCKED_PENDING_OPS',
    });
  });

  it('desconexão permitida remove a conexão local', async () => {
    const { service } = harness();
    await connect(service);
    const disconnected = await service.disconnectDefinitively(CLINIC_A);
    expect(disconnected.status).toBe('disconnected');
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('disconnected');
  });

  it('isola estabelecimentos e não lê nem altera a conexão de outra clínica', async () => {
    const { service } = harness();
    await connect(service, CLINIC_A);
    expect((await service.getPublicConnection(CLINIC_B)).status).toBe('not_connected');
    await expect(service.deactivateCharges(CLINIC_B)).rejects.toMatchObject({
      code: 'RECEBE_MP_NOT_CONNECTED',
    });
    await expect(service.disconnectDefinitively(CLINIC_B)).resolves.toMatchObject({ status: 'disconnected' });
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('connected');
  });

  it('bloqueia conexão sem grant ativo e reconexão com conta diferente', async () => {
    const denied = harness(env(), { getGrant: async () => null });
    await expect(denied.service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A })).rejects.toMatchObject({
      code: 'RECEBE_GRANT_REQUIRED',
    });

    let currentUserId = 3818300685;
    let nickname = 'CLINICAEXEMPLO';
    const { service } = harness(env(), {
      client: {
        async exchangeAuthorizationCode() {
          return { ...token(), user_id: currentUserId };
        },
        async refreshTokens() {
          return token();
        },
        async getCurrentUser() {
          return { id: currentUserId, nickname, site_id: 'MLB' };
        },
      },
    });
    await connect(service);
    currentUserId = 3999999999;
    nickname = 'OUTRACONTA';
    const started = await service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A });
    await expect(
      service.completeCallback({
        code: 'auth-code-not-real',
        state: new URL(started.authorization_url).searchParams.get('state'),
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_MP_ACCOUNT_MISMATCH' });
    expect((await service.getPublicConnection(CLINIC_A)).account_nickname).toBe('CLINICAEXEMPLO');
  });

  it('mesma conta em duas clínicas independentes é recusada sem alterar a conexão original', async () => {
    const { store, service } = harness();
    await connect(service, CLINIC_A);
    await expect(connect(service, CLINIC_B)).rejects.toMatchObject({
      code: 'RECEBE_MP_ACCOUNT_IN_USE',
      message: 'Esta conta Mercado Pago já está vinculada a outro estabelecimento no PetMi.',
    });
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('connected');
    expect((await service.getPublicConnection(CLINIC_B)).status).toBe('not_connected');
    expect(await store.listClinicOauthSecrets(CLINIC_B)).toEqual([]);
    expect(await service.findClinicIdByMercadoPagoUser('3818300685')).toBe(CLINIC_A);
  });

  it('flag de conexão desligada bloqueia o início da autorização', async () => {
    const { service } = harness(env({ HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED: 'false' }));
    await expect(service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A })).rejects.toMatchObject({
      code: 'RECEBE_MERCADOPAGO_OAUTH_DISABLED',
    });
  });

  it('flag OAuth desligada ainda permite desativar e desconectar conta existente', async () => {
    const store = createMemoryRecebeMercadoPagoStore();
    const connected = createRecebeMercadoPagoConnectionService({
      store,
      client: mockClient(),
      env: env(),
      now: () => new Date('2026-12-22T18:00:00.000Z'),
      getGrant: async () => ({ status: 'active' }),
    });
    await connect(connected);
    const closed = createRecebeMercadoPagoConnectionService({
      store,
      client: mockClient(),
      env: env({ HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED: 'false' }),
      now: () => new Date('2026-12-22T18:00:00.000Z'),
      getGrant: async () => ({ status: 'active' }),
    });
    await expect(closed.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A })).rejects.toMatchObject({
      code: 'RECEBE_MERCADOPAGO_OAUTH_DISABLED',
    });
    expect((await closed.deactivateCharges(CLINIC_A)).status).toBe('charges_disabled');
    expect((await closed.disconnectDefinitively(CLINIC_A)).status).toBe('disconnected');
  });

  it('falha na leitura não devolve não conectado e preserva o contrato mínimo', async () => {
    const store = createMemoryRecebeMercadoPagoStore();
    store.getConfig = async () => {
      throw new Error('leitura indisponível');
    };
    const service = createRecebeMercadoPagoConnectionService({
      store,
      client: mockClient(),
      env: env(),
      now: () => new Date('2026-12-22T18:00:00.000Z'),
      getGrant: async () => ({ status: 'active' }),
    });
    await expect(service.getPublicConnection(CLINIC_A)).rejects.toThrow(/leitura indisponível/);
    const fallback = unavailableRecebeMpConnectionView();
    expect(fallback.status).toBe('status_unavailable');
    expect(fallback.status).not.toBe('not_connected');
    expect(fallback).not.toHaveProperty('live_mode');
    const statusSource = readFileSync(path.resolve(__dirname, '../recebeController.ts'), 'utf8');
    expect(statusSource).toContain('unavailableRecebeMpConnectionView');
    expect(statusSource).toContain('getClinicInfinitePayConfig');
    expect(statusSource).not.toContain("status: 'not_connected'");
  });

  it('mesmo conectado, Mercado Pago continua bloqueado para cobrança', async () => {
    const { service } = harness();
    await connect(service);
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    expect(() => getTutorPaymentProvider('mercadopago')).toThrow(/confirmação e a conciliação/);
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'false';
  });

  it('rotas sensíveis exigem manage, leitura exige read e a InfinitePay permanece', () => {
    const routes = readFileSync(path.resolve(__dirname, '../../routes/index.ts'), 'utf8');
    const controller = readFileSync(path.resolve(__dirname, '../recebeMercadoPagoController.ts'), 'utf8');
    const status = readFileSync(path.resolve(__dirname, '../recebeController.ts'), 'utf8');
    expect(routes).toContain("'/recebe/mercadopago/oauth/start'");
    expect(routes).toContain("requirePermission('hub.recebe.manage')");
    expect(routes).toContain("'/recebe/mercadopago/deactivate'");
    expect(routes).toContain("'/recebe/mercadopago/disconnect'");
    expect(routes).toContain("'/recebe/mercadopago/connection'");
    expect(routes).toContain("requirePermission('hub.recebe.read')");
    expect(routes).toContain("'/recebe/provider/infinitepay'");
    expect(routes).not.toMatch(/mercadopago\/oauth\/start[\s\S]{0,180}hub\.recebe\.create/);
    expect(controller).toContain('/hub/configuracoes-sistema/petmi-recebe?mp_oauth=');
    expect(status).toContain("id: 'infinitepay'");
    expect(status).toContain('putInfinitePayConfig');
    expect(getTutorPaymentProvider('infinitepay').id).toBe('infinitepay');
  });
});
