import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRecebeMercadoPagoConnectionService } from '../recebeMercadoPagoConnectionService.js';
import { createMemoryRecebeMercadoPagoStore } from '../recebeMercadoPagoStore.js';
import type { MercadoPagoTokenResponse, RecebeMercadoPagoOAuthClient } from '../recebeMercadoPagoOAuthClient.js';
import {
  historicalRecebeMpProviderActionBlocked,
  resolveRecebeMpHistoricalOwner,
} from '../recebeMercadoPagoHistoricalOwnership.js';
import { recebeMpAccountOccupiesBinding } from '../recebeMercadoPagoUniqueness.js';
import { getTutorPaymentProvider } from '../providers/getTutorPaymentProvider.js';

const CLINIC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLINIC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_A = '11111111-1111-4111-8111-111111111111';
const ACCESS = 'oauth-access-token-clinic-a-not-real';
const REFRESH = 'oauth-refresh-token-clinic-a-not-real';
const MIGRATIONS = path.resolve(__dirname, '../../../../../database_migrations/petimi_hub');

function env(): NodeJS.ProcessEnv {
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

function harness() {
  const store = createMemoryRecebeMercadoPagoStore();
  const service = createRecebeMercadoPagoConnectionService({
    store,
    client: mockClient(),
    env: env(),
    now: () => new Date('2026-12-22T18:00:00.000Z'),
    getGrant: async () => ({ status: 'active' }),
  });
  return { store, service };
}

async function connect(service: ReturnType<typeof harness>['service'], clinicId: string) {
  const started = await service.startAuthorization({ clinicId, actorUserId: USER_A });
  return service.completeCallback({
    code: 'auth-code-not-real',
    state: new URL(started.authorization_url).searchParams.get('state'),
  });
}

describe('A3 unicidade da conta Mercado Pago', () => {
  const original = { ...process.env };

  beforeAll(() => {
    Object.assign(process.env, env());
  });

  afterAll(() => {
    process.env = original;
  });

  it('índice parcial por mp_user_id cobre todos os estados que conservam o identificador', () => {
    expect(
      recebeMpAccountOccupiesBinding({
        connectionStatus: 'authorization_in_progress',
        publicConfig: { mp_user_id: '3818300685' },
      }),
    ).toBe(true);
    expect(
      recebeMpAccountOccupiesBinding({
        connectionStatus: 'disconnected',
        publicConfig: { mp_user_id: '3818300685' },
      }),
    ).toBe(false);
    expect(
      recebeMpAccountOccupiesBinding({
        connectionStatus: 'connected',
        publicConfig: { mp_user_id: '3818300685' },
        unitId: 'unit-1',
      }),
    ).toBe(false);
    const sql = readFileSync(path.join(MIGRATIONS, '234_hub_recebe_mp_account_uniqueness.sql'), 'utf8');
    expect(sql).toContain('uniq_hub_recebe_mp_user_occupying');
    expect(sql).toContain("connection_status IS DISTINCT FROM 'disconnected'");
    expect(sql).toContain('RECEBE_MP_ACCOUNT_IN_USE');
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.hub_recebe_mp_rotate_oauth_credentials');
    expect(sql).toContain('FROM authenticated');
    expect(sql).not.toContain('CREATE DATABASE');
  });

  it('callbacks concorrentes de estabelecimentos diferentes deixam só a primeira conexão', async () => {
    const { store, service } = harness();
    const startA = await service.startAuthorization({ clinicId: CLINIC_A, actorUserId: USER_A });
    const startB = await service.startAuthorization({ clinicId: CLINIC_B, actorUserId: USER_A });
    const results = await Promise.allSettled([
      service.completeCallback({
        code: 'auth-code-a',
        state: new URL(startA.authorization_url).searchParams.get('state'),
      }),
      service.completeCallback({
        code: 'auth-code-b',
        state: new URL(startB.authorization_url).searchParams.get('state'),
      }),
    ]);
    const fulfilled = results.filter((item) => item.status === 'fulfilled');
    const rejected = results.filter((item) => item.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'RECEBE_MP_ACCOUNT_IN_USE' });
    const statusA = (await service.getPublicConnection(CLINIC_A)).status;
    const statusB = (await service.getPublicConnection(CLINIC_B)).status;
    expect([statusA, statusB].filter((status) => status === 'connected')).toHaveLength(1);
    const loser = statusA === 'connected' ? CLINIC_B : CLINIC_A;
    const winner = statusA === 'connected' ? CLINIC_A : CLINIC_B;
    expect(await store.listClinicOauthSecrets(loser)).toEqual([]);
    expect((await store.listClinicOauthSecrets(winner)).length).toBeGreaterThan(0);
    expect((await service.getPublicConnection(loser)).account_nickname).toBeNull();
    expect((rejected[0] as PromiseRejectedResult).reason.message).toBe(
      'Esta conta Mercado Pago já está vinculada a outro estabelecimento no PetMi.',
    );
    expect((rejected[0] as PromiseRejectedResult).reason.message).not.toContain(winner);
  });

  it('reconexão da mesma conta no estabelecimento original permanece permitida', async () => {
    const { service } = harness();
    await connect(service, CLINIC_A);
    await service.markRenewalRequired(CLINIC_A);
    const again = await connect(service, CLINIC_A);
    expect(again.status).toBe('connected');
    expect(again.account_nickname).toBe('CLINICAEXEMPLO');
  });

  it('conta desativada, revogada ou com reconexão necessária continua ocupando o vínculo', async () => {
    const { service } = harness();
    await connect(service, CLINIC_A);
    await service.deactivateCharges(CLINIC_A);
    await expect(connect(service, CLINIC_B)).rejects.toMatchObject({ code: 'RECEBE_MP_ACCOUNT_IN_USE' });
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('charges_disabled');

    await service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-unique-revoke',
      action: 'application.deauthorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '2026-12-22T18:05:00.000Z',
    });
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('revoked');
    await expect(connect(service, CLINIC_B)).rejects.toMatchObject({ code: 'RECEBE_MP_ACCOUNT_IN_USE' });

    await service.processConnectNotification({
      clinicId: CLINIC_A,
      notificationId: 'evt-unique-verify',
      action: 'application.authorized',
      userId: '3818300685',
      applicationId: '2248348805013639',
      eventAt: '2026-12-22T18:06:00.000Z',
    });
    const current = await service.getPublicConnection(CLINIC_A);
    if (current.status !== 'reconnect_required') {
      await connect(service, CLINIC_A);
      await service.markRenewalRequired(CLINIC_A);
    }
    await expect(connect(service, CLINIC_B)).rejects.toMatchObject({ code: 'RECEBE_MP_ACCOUNT_IN_USE' });
    expect((await service.getPublicConnection(CLINIC_A)).status).not.toBe('disconnected');
    expect(await service.findClinicIdByMercadoPagoUser('3818300685')).toBe(CLINIC_A);
  });

  it('desconexão com operação pendente não libera o vínculo', async () => {
    const { store, service } = harness();
    store.seedFinancialHistory(CLINIC_A, ['intent-open-unique'], ['intent-open-unique']);
    await connect(service, CLINIC_A);
    await expect(service.disconnectDefinitively(CLINIC_A)).rejects.toMatchObject({
      code: 'RECEBE_MP_DISCONNECT_BLOCKED_PENDING_OPS',
    });
    await expect(connect(service, CLINIC_B)).rejects.toMatchObject({ code: 'RECEBE_MP_ACCOUNT_IN_USE' });
    expect(await service.findClinicIdByMercadoPagoUser('3818300685')).toBe(CLINIC_A);
  });

  it('desconexão definitiva sem pendência libera o vínculo e preserva o histórico da origem', async () => {
    const { store, service } = harness();
    store.seedFinancialHistory(CLINIC_A, ['intent-paid-unique']);
    await connect(service, CLINIC_A);
    await service.disconnectDefinitively(CLINIC_A);
    expect(await service.findClinicIdByMercadoPagoUser('3818300685')).toBeNull();
    const transferred = await connect(service, CLINIC_B);
    expect(transferred.status).toBe('connected');
    expect(await store.listFinancialHistory(CLINIC_A)).toEqual([{ id: 'intent-paid-unique', pending: false }]);
    expect(await store.listFinancialHistory(CLINIC_B)).toEqual([]);
    expect(await service.findClinicIdByMercadoPagoUser('3818300685')).toBe(CLINIC_B);
    expect((await service.getPublicConnection(CLINIC_A)).status).toBe('disconnected');
  });

  it('webhook histórico usa a cobrança original e não o vínculo atual do mp_user_id', () => {
    const owner = resolveRecebeMpHistoricalOwner({
      charge: {
        intentId: 'intent-paid-unique',
        clinicId: CLINIC_A,
        provider: 'mercadopago',
        providerConfigId: 'cfg-a',
        providerConfigVersionId: 'ver-a',
        recordedMpUserId: '3818300685',
      },
      currentBinding: { clinicId: CLINIC_B, mpUserId: '3818300685' },
    });
    expect(owner.clinicId).toBe(CLINIC_A);
    expect(owner.providerConfigVersionId).toBe('ver-a');
    expect(owner.usedCurrentBinding).toBe(false);
    expect(
      historicalRecebeMpProviderActionBlocked({
        originClinicId: CLINIC_A,
        originHasCredentials: false,
        currentBindingClinicId: CLINIC_B,
      }).blocked,
    ).toBe(true);
  });

  it('isolamento, InfinitePay, InfiniteTap e billing SaaS permanecem intactos', () => {
    expect(getTutorPaymentProvider('infinitepay').id).toBe('infinitepay');
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    expect(() => getTutorPaymentProvider('mercadopago')).toThrow(/ainda não está disponível|não está habilitado/);
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'false';
    const billing = readFileSync(path.resolve(__dirname, '../../hubMercadoPago.ts'), 'utf8');
    const tap = readFileSync(path.resolve(__dirname, '../recebeController.ts'), 'utf8');
    expect(billing).toContain('MERCADOPAGO_ACCESS_TOKEN');
    expect(billing).not.toContain('HUB_RECEBE_MP_');
    expect(tap).toContain('infinite_tap');
    const uniqueness = readFileSync(path.resolve(__dirname, '../recebeMercadoPagoUniqueness.ts'), 'utf8');
    expect(uniqueness).not.toContain('MERCADOPAGO_ACCESS_TOKEN');
  });
});
