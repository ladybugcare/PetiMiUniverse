jest.mock('../../../../config/supabase', () =>
  require('../../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule(),
);

jest.mock('../recebeEntitlements.js', () => ({
  assertRecebeCreateAccess: jest.fn(async () => ({ status: 'active' })),
  getRecebeGrant: jest.fn(async () => ({
    status: 'active',
    starts_at: '2026-01-01T00:00:00.000Z',
    ends_at: null,
  })),
  isRecebeGrantActiveForCreate: jest.fn(() => true),
}));

import { configureSupabaseMock, getMockSupabaseClient } from '../../../../__tests__/helpers/supabaseTestDouble';
import { encryptRecebeSecret } from '../recebeSecrets.js';
import { createOrReusePaymentIntent, cancelLocalRecebeIntent } from '../recebeIntentService.js';
import { evaluateRecebeCheckoutEligibility } from '../recebeCheckoutEligibility.js';
import { loadRecebeMercadoPagoChargeCredentials } from '../recebeMercadoPagoChargeCredentials.js';
import { getTutorPaymentProvider } from '../providers/getTutorPaymentProvider.js';
import { mercadoPagoAccessToken } from '../../hubMercadoPago.js';

const CLINIC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLINIC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COMANDA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const RECEIVABLE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CONFIG_A = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const VERSION_A = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const CONFIG_B = '99999999-9999-4999-8999-999999999999';
const VERSION_B = '88888888-8888-4888-8888-888888888888';
const ACCESS_A = 'oauth-access-clinic-a-not-real';
const ACCESS_B = 'oauth-access-clinic-b-not-real';
const CHECKOUT = 'https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORDTESTA4';

function secretRow(clinicId: string, versionId: string, purpose: 'oauth_access_token' | 'oauth_refresh_token', token: string) {
  return {
    clinic_id: clinicId,
    config_version_id: versionId,
    purpose,
    ...encryptRecebeSecret({
      plaintext: token,
      clinicId,
      configVersionId: versionId,
      provider: 'mercadopago',
      purpose,
    }),
  };
}

function seed(opts?: { mpA?: boolean; infinitePay?: boolean; intent?: Record<string, unknown> }) {
  const expires = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
  configureSupabaseMock({
    tables: {
      clinic_hub_addon_entitlements: [
        {
          clinic_id: CLINIC_A,
          module_slug: 'recebe',
          status: 'active',
          starts_at: '2026-01-01T00:00:00.000Z',
          ends_at: null,
        },
      ],
      hub_tutor_payment_provider_configs: [
        ...(opts?.infinitePay
          ? [
              {
                id: 'cfg-ip',
                clinic_id: CLINIC_A,
                unit_id: null,
                provider: 'infinitepay',
                status: 'ready',
                current_version_id: 'ver-ip',
                public_config: { handle: 'clinica' },
              },
            ]
          : []),
        ...(opts?.mpA !== false
          ? [
              {
                id: CONFIG_A,
                clinic_id: CLINIC_A,
                unit_id: null,
                provider: 'mercadopago',
                status: 'ready',
                connection_status: 'connected',
                connection_epoch: 1,
                current_version_id: VERSION_A,
                public_config: {
                  mp_user_id: '3818300685',
                  token_expires_at: expires,
                },
              },
              {
                id: CONFIG_B,
                clinic_id: CLINIC_B,
                unit_id: null,
                provider: 'mercadopago',
                status: 'ready',
                connection_status: 'connected',
                connection_epoch: 1,
                current_version_id: VERSION_B,
                public_config: {
                  mp_user_id: '9999999999',
                  token_expires_at: expires,
                },
              },
            ]
          : []),
      ],
      hub_tutor_payment_provider_secrets: [
        secretRow(CLINIC_A, VERSION_A, 'oauth_access_token', ACCESS_A),
        secretRow(CLINIC_A, VERSION_A, 'oauth_refresh_token', 'oauth-refresh-clinic-a-not-real'),
        secretRow(CLINIC_B, VERSION_B, 'oauth_access_token', ACCESS_B),
        secretRow(CLINIC_B, VERSION_B, 'oauth_refresh_token', 'oauth-refresh-clinic-b-not-real'),
      ],
      hub_receivables: [
        {
          id: RECEIVABLE,
          clinic_id: CLINIC_A,
          final_amount: 10,
          status: 'pending',
          guardian_id: null,
          unit_id: null,
          comanda_id: COMANDA,
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      hub_payments: [],
      hub_financial_adjustments: [],
      hub_receivable_lines: [],
      hub_comanda_items: [],
      hub_payment_intents: opts?.intent ? [opts.intent] : [],
      hub_payment_intent_allocations: [],
      hub_payment_intent_events: [],
      hub_payment_provider_transactions: [],
    },
  });
}

describe('Recebe A4 — adapter Orders e checkout', () => {
  const env = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.HUB_RECEBE_ENABLED = 'true';
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE = 'true';
    process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK = 'test-kek-recebe-secrets-32chars-min!!';
    process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK_ID = 'test-v1';
    process.env.MERCADOPAGO_ACCESS_TOKEN = 'billing-access-token-must-not-be-used';
    seed();
  });

  afterEach(() => {
    process.env = { ...env };
    global.fetch = originalFetch;
  });

  it('flag desligada impede factory e criação', async () => {
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'false';
    expect(() => getTutorPaymentProvider('mercadopago')).toThrow(/não está habilitado/);
    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC_A,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança',
        provider: 'mercadopago',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_MERCADOPAGO_DISABLED' });
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents).toHaveLength(0);
  });

  it('cria Order com token da clínica A, sem billing e sem liquidar', async () => {
    const fetchMock = jest.fn(async (_url: unknown, init?: RequestInit) => {
      expect(String((init?.headers as Record<string, string>).Authorization)).toBe(`Bearer ${ACCESS_A}`);
      expect(String((init?.headers as Record<string, string>).Authorization)).not.toContain(
        'billing-access-token-must-not-be-used',
      );
      expect(String(init?.body)).not.toContain('marketplace_fee');
      expect(String(init?.body)).not.toContain('payer');
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: 'ORDTESTA4',
          status: 'created',
          checkout_url: CHECKOUT,
          total_amount: '10.00',
          user_id: '3818300685',
          external_reference: String(JSON.parse(String(init?.body)).external_reference),
        }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const created = await createOrReusePaymentIntent({
      clinicId: CLINIC_A,
      sourceType: 'comanda',
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      description: 'Cobrança comanda',
      provider: 'mercadopago',
    });

    expect(created.intent.status).toBe('open');
    expect(created.intent.checkout_url).toBe(CHECKOUT);
    expect(created.intent.provider).toBe('mercadopago');
    expect(created.intent.provider_order_id).toBe('ORDTESTA4');
    expect(created.intent.provider_config_version_id).toBe(VERSION_A);
    expect(getMockSupabaseClient()._state.tables.hub_payment_provider_transactions).toHaveLength(0);
    expect(getMockSupabaseClient()._state.tables.hub_receivables[0]?.status).toBe('pending');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('isola credencial por estabelecimento e recusa fallback de billing', async () => {
    const credsA = await loadRecebeMercadoPagoChargeCredentials({
      clinicId: CLINIC_A,
      purpose: 'create',
    });
    const credsB = await loadRecebeMercadoPagoChargeCredentials({
      clinicId: CLINIC_B,
      purpose: 'create',
    });
    expect(credsA.accessToken).toBe(ACCESS_A);
    expect(credsB.accessToken).toBe(ACCESS_B);
    expect(credsA.accessToken).not.toBe(credsB.accessToken);
    expect(credsA.accessToken).not.toBe(mercadoPagoAccessToken());
  });

  it('timeout ambíguo não cria segunda cobrança', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('timeout');
    }) as unknown as typeof fetch;

    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC_A,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança',
        provider: 'mercadopago',
      }),
    ).rejects.toMatchObject({ code: 'CREATION_UNKNOWN' });

    const intents = getMockSupabaseClient()._state.tables.hub_payment_intents;
    expect(intents).toHaveLength(1);
    expect(intents[0]?.status).toBe('creation_unknown');

    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC_A,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança',
        provider: 'infinitepay',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_PROVIDER_OPEN' });
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents).toHaveLength(1);

    const fetchAfterTimeout = global.fetch as unknown as jest.Mock;
    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC_A,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança alterada',
        provider: 'mercadopago',
      }),
    ).rejects.toMatchObject({ code: 'CREATION_UNKNOWN' });
    expect(fetchAfterTimeout).toHaveBeenCalledTimes(1);
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents[0]?.status).toBe('creation_unknown');
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents[0]?.request_payload).toMatchObject({
      description: 'Cobrança',
    });
  });

  it('recovery com provider_order_id consulta a Order e não recria', async () => {
    seed({
      intent: {
        id: 'intent-mp-unknown',
        clinic_id: CLINIC_A,
        provider: 'mercadopago',
        channel: 'checkout_link',
        source_type: 'comanda',
        source_id: COMANDA,
        status: 'creation_unknown',
        checkout_url: null,
        fingerprint: 'abc',
        valid_until: new Date(Date.now() + 3600_000).toISOString(),
        amount_cents: 1000,
        currency: 'BRL',
        order_nsu: 'intent-mp-unknown',
        provider_order_id: 'ORDTESTA4',
        provider_config_id: CONFIG_A,
        provider_config_version_id: VERSION_A,
        request_payload: {
          idempotency_key: 'intent-mp-unknown',
          description: 'Cobrança original',
          items: [{ title: 'Consulta', quantity: 1, unit_price: '10.00' }],
          mp_user_id: '3818300685',
          amount_cents: 1000,
          currency: 'BRL',
        },
      },
    });
    const fetchMock = jest.fn(async (url: unknown) => {
      expect(String(url)).toContain('/v1/orders/ORDTESTA4');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'ORDTESTA4',
          status: 'created',
          checkout_url: CHECKOUT,
          total_amount: '10.00',
          currency: 'BRL',
          user_id: '3818300685',
          external_reference: 'intent-mp-unknown',
        }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const recovered = await createOrReusePaymentIntent({
      clinicId: CLINIC_A,
      sourceType: 'comanda',
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      description: 'Cobrança alterada depois',
      provider: 'mercadopago',
    });
    expect(recovered.intent.status).toBe('open');
    expect(recovered.intent.checkout_url).toBe(CHECKOUT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toMatch(/\/v1\/orders$/);
  });

  it('reusa a mesma Order com a mesma chave de idempotência', async () => {
    const fetchMock = jest.fn(async (_url: unknown, init?: RequestInit) => ({
      ok: true,
      status: 201,
      json: async () => ({
        id: 'ORDTESTA4',
        status: 'created',
        checkout_url: CHECKOUT,
        total_amount: '10.00',
        user_id: '3818300685',
        external_reference: String(JSON.parse(String(init?.body)).external_reference),
      }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const first = await createOrReusePaymentIntent({
      clinicId: CLINIC_A,
      sourceType: 'comanda',
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      description: 'Cobrança comanda',
      provider: 'mercadopago',
    });
    const second = await createOrReusePaymentIntent({
      clinicId: CLINIC_A,
      sourceType: 'comanda',
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      description: 'Cobrança comanda',
      provider: 'mercadopago',
    });
    expect(second.reused).toBe(true);
    expect(second.intent.id).toBe(first.intent.id);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('bloqueia troca de provedor e cancelamento local enquanto a Order pode continuar pagável', async () => {
    seed({
      infinitePay: true,
      intent: {
        id: 'intent-mp-open',
        clinic_id: CLINIC_A,
        provider: 'mercadopago',
        channel: 'checkout_link',
        source_type: 'comanda',
        source_id: COMANDA,
        status: 'open',
        checkout_url: CHECKOUT,
        fingerprint: 'abc',
        valid_until: new Date(Date.now() - 3600_000).toISOString(),
        amount_cents: 1000,
        order_nsu: 'intent-mp-open',
      },
    });
    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC_A,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança',
        provider: 'infinitepay',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_PROVIDER_OPEN' });
    await expect(
      cancelLocalRecebeIntent({ clinicId: CLINIC_A, intentId: 'intent-mp-open' }),
    ).rejects.toMatchObject({ code: 'RECEBE_MP_CANCEL_UNPROVEN' });
  });

  it('elegibilidade não trata configuração cadastrada como cobrança disponível', async () => {
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'false';
    const disabled = await evaluateRecebeCheckoutEligibility({ clinicId: CLINIC_A });
    expect(disabled.eligible_providers).not.toContain('mercadopago');

    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE = 'true';
    seed({ infinitePay: true });
    const both = await evaluateRecebeCheckoutEligibility({ clinicId: CLINIC_A, grantAlreadyAsserted: true });
    expect(both.eligible_providers).toEqual(expect.arrayContaining(['infinitepay', 'mercadopago']));

    seed({ mpA: false, infinitePay: true });
    const onlyIp = await evaluateRecebeCheckoutEligibility({ clinicId: CLINIC_A, grantAlreadyAsserted: true });
    expect(onlyIp.eligible_providers).toEqual(['infinitepay']);

    seed({ mpA: true, infinitePay: false });
    const onlyMp = await evaluateRecebeCheckoutEligibility({ clinicId: CLINIC_A, grantAlreadyAsserted: true });
    expect(onlyMp.eligible_providers).toEqual(['mercadopago']);

    seed({ mpA: true, infinitePay: false });
    const configs = getMockSupabaseClient()._state.tables.hub_tutor_payment_provider_configs;
    const mp = configs.find((row: { provider?: string; clinic_id?: string }) => row.provider === 'mercadopago' && row.clinic_id === CLINIC_A);
    if (mp) mp.connection_status = 'reconnect_required';
    const unavailable = await evaluateRecebeCheckoutEligibility({ clinicId: CLINIC_A, grantAlreadyAsserted: true });
    expect(unavailable.eligible_providers).toEqual([]);

    seed({ mpA: false, infinitePay: false });
    const none = await evaluateRecebeCheckoutEligibility({ clinicId: CLINIC_A, grantAlreadyAsserted: true });
    expect(none.eligible_providers).toEqual([]);

    seed({ infinitePay: true });
    const noPermission = await evaluateRecebeCheckoutEligibility({
      clinicId: CLINIC_A,
      grantAlreadyAsserted: true,
      canCreate: false,
    });
    expect(noPermission.eligible_providers).toEqual([]);
  });

  it('clínica só com Mercado Pago cria a Order sem o cliente informar o provedor', async () => {
    seed({ mpA: true, infinitePay: false });
    const fetchMock = jest.fn(async (_url: unknown, init?: RequestInit) => ({
      ok: true,
      status: 201,
      json: async () => ({
        id: 'ORDTESTA4',
        status: 'created',
        checkout_url: CHECKOUT,
        total_amount: '10.00',
        user_id: '3818300685',
        external_reference: String(JSON.parse(String(init?.body)).external_reference),
      }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const created = await createOrReusePaymentIntent({
      clinicId: CLINIC_A,
      sourceType: 'comanda',
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      description: 'Cobrança comanda',
    });
    expect(created.intent.provider).toBe('mercadopago');
    expect(created.intent.provider_order_id).toBe('ORDTESTA4');
  });

  it('backend recusa cobrança Mercado Pago quando a conexão está indisponível', async () => {
    seed({ mpA: true, infinitePay: false });
    const configs = getMockSupabaseClient()._state.tables.hub_tutor_payment_provider_configs;
    const mp = configs.find(
      (row: { provider?: string; clinic_id?: string }) => row.provider === 'mercadopago' && row.clinic_id === CLINIC_A,
    );
    if (mp) mp.connection_status = 'reconnect_required';
    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC_A,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança',
        provider: 'mercadopago',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_PROVIDER_UNAVAILABLE' });
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents).toHaveLength(0);
  });

  it('consulta que falha preserva creation_unknown e não reenvia a Order', async () => {
    seed({
      intent: {
        id: 'intent-mp-unknown',
        clinic_id: CLINIC_A,
        provider: 'mercadopago',
        channel: 'checkout_link',
        source_type: 'comanda',
        source_id: COMANDA,
        status: 'creation_unknown',
        checkout_url: null,
        fingerprint: 'abc',
        valid_until: new Date(Date.now() + 3600_000).toISOString(),
        amount_cents: 1000,
        currency: 'BRL',
        order_nsu: 'intent-mp-unknown',
        provider_order_id: 'ORDTESTA4',
        provider_config_id: CONFIG_A,
        provider_config_version_id: VERSION_A,
        request_payload: {
          idempotency_key: 'intent-mp-unknown',
          description: 'Cobrança original',
          items: [{ title: 'Consulta', quantity: 1, unit_price: '10.00' }],
          mp_user_id: '3818300685',
          amount_cents: 1000,
          currency: 'BRL',
        },
      },
    });
    const fetchMock = jest.fn(async (url: unknown) => {
      expect(String(url)).toContain('/v1/orders/ORDTESTA4');
      return { ok: false, status: 503, json: async () => ({ message: 'unavailable' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC_A,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança alterada depois',
        provider: 'mercadopago',
      }),
    ).rejects.toMatchObject({ code: 'CREATION_UNKNOWN' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toMatch(/\/v1\/orders$/);
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents[0]?.status).toBe('creation_unknown');
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents[0]?.request_payload).toMatchObject({
      idempotency_key: 'intent-mp-unknown',
      description: 'Cobrança original',
    });
  });
});
