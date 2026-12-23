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
import { createOrReusePaymentIntent } from '../recebeIntentService.js';
import { evaluateRecebeCheckoutEligibility } from '../recebeCheckoutEligibility.js';
import {
  isRecebeMercadoPagoCheckoutEnabled,
  isRecebeMercadoPagoFinancialPipelineReady,
} from '../recebeMercadoPagoFeatureFlag.js';
import {
  assertNoUnresolvedMercadoPagoChargeForReceivable,
  mercadoPagoIntentStillPayable,
} from '../recebeMercadoPagoIntegrity.js';
import { MercadoPagoOrdersProvider } from '../providers/mercadoPagoOrdersProvider.js';

const CLINIC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMANDA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const RECEIVABLE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CONFIG_A = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const VERSION_A = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const ACCESS_A = 'oauth-access-clinic-a-not-real';

function secretRow(purpose: 'oauth_access_token' | 'oauth_refresh_token', token: string) {
  return {
    clinic_id: CLINIC_A,
    config_version_id: VERSION_A,
    purpose,
    ...encryptRecebeSecret({
      plaintext: token,
      clinicId: CLINIC_A,
      configVersionId: VERSION_A,
      provider: 'mercadopago',
      purpose,
    }),
  };
}

function seed(opts?: { intent?: Record<string, unknown> }) {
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
        {
          id: CONFIG_A,
          clinic_id: CLINIC_A,
          unit_id: null,
          provider: 'mercadopago',
          status: 'ready',
          connection_status: 'connected',
          connection_epoch: 1,
          current_version_id: VERSION_A,
          public_config: { mp_user_id: '3818300685', token_expires_at: expires },
        },
      ],
      hub_tutor_payment_provider_secrets: [
        secretRow('oauth_access_token', ACCESS_A),
        secretRow('oauth_refresh_token', 'oauth-refresh-clinic-a-not-real'),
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
      hub_charge_bundle_items: [],
      hub_payment_intents: opts?.intent ? [opts.intent] : [],
      hub_payment_intent_allocations: opts?.intent
        ? [
            {
              intent_id: opts.intent.id,
              clinic_id: CLINIC_A,
              receivable_id: RECEIVABLE,
              allocated_amount: 10,
              sort_order: 0,
            },
          ]
        : [],
      hub_payment_intent_events: [],
      hub_payment_provider_transactions: [],
    },
  });
}

describe('Recebe A5 — integridade e bloqueio prematuro', () => {
  const env = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.HUB_RECEBE_ENABLED = 'true';
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK = 'test-kek-recebe-secrets-32chars-min!!';
    process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK_ID = 'test-v1';
    seed();
  });

  afterEach(() => {
    process.env = { ...env };
    global.fetch = originalFetch;
  });

  it('flag de cobrança sozinha não torna o checkout Mercado Pago elegível', async () => {
    delete process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE;
    expect(isRecebeMercadoPagoFinancialPipelineReady()).toBe(false);
    expect(isRecebeMercadoPagoCheckoutEnabled()).toBe(false);
    const eligibility = await evaluateRecebeCheckoutEligibility({
      clinicId: CLINIC_A,
      grantAlreadyAsserted: true,
    });
    expect(eligibility.eligible_providers).not.toContain('mercadopago');
    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC_A,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança',
        provider: 'mercadopago',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_MERCADOPAGO_FINANCIAL_PIPELINE_UNAVAILABLE' });
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents).toHaveLength(0);
  });

  it('HTTP 400 na criação permanece creation_unknown e não libera nova cobrança', async () => {
    process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE = 'true';
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ message: 'bad_request' }),
    })) as unknown as typeof fetch;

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
    expect(intents[0]?.request_payload).toMatchObject({ amount_cents: 1000, currency: 'BRL' });
  });

  it('intent Mercado Pago expired continua bloqueando nova cobrança e baixa manual', async () => {
    process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE = 'true';
    seed({
      intent: {
        id: 'intent-mp-expired',
        clinic_id: CLINIC_A,
        provider: 'mercadopago',
        channel: 'checkout_link',
        source_type: 'comanda',
        source_id: COMANDA,
        status: 'expired',
        checkout_url: 'https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORDTESTA5',
        fingerprint: 'abc',
        valid_until: new Date(Date.now() - 3600_000).toISOString(),
        amount_cents: 1000,
        currency: 'BRL',
        order_nsu: 'intent-mp-expired',
        provider_order_id: 'ORDTESTA5',
      },
    });
    expect(mercadoPagoIntentStillPayable({ provider: 'mercadopago', status: 'expired' })).toBe(true);
    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC_A,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança',
        provider: 'mercadopago',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_PROVIDER_OPEN' });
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
      assertNoUnresolvedMercadoPagoChargeForReceivable({
        clinicId: CLINIC_A,
        receivableId: RECEIVABLE,
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_MP_CHARGE_OPEN' });
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents).toHaveLength(1);
    expect(getMockSupabaseClient()._state.tables.hub_receivables[0]?.status).toBe('pending');
  });

  it('criação interrompida permanece ambígua após o tempo de creating', async () => {
    process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE = 'true';
    seed({
      intent: {
        id: 'intent-mp-creating',
        clinic_id: CLINIC_A,
        provider: 'mercadopago',
        channel: 'checkout_link',
        source_type: 'comanda',
        source_id: COMANDA,
        status: 'creating',
        checkout_url: null,
        fingerprint: 'abc',
        valid_until: new Date(Date.now() + 3600_000).toISOString(),
        amount_cents: 1000,
        currency: 'BRL',
        order_nsu: 'intent-mp-creating',
        created_at: new Date(Date.now() - 120_000).toISOString(),
        updated_at: new Date(Date.now() - 120_000).toISOString(),
        request_payload: {
          idempotency_key: 'intent-mp-creating',
          description: 'Cobrança original',
          amount_cents: 1000,
          currency: 'BRL',
        },
      },
    });
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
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
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents[0]?.status).toBe('creation_unknown');
    expect(getMockSupabaseClient()._state.tables.hub_payment_intents[0]?.request_payload).toMatchObject({
      description: 'Cobrança original',
    });
  });

  it('adapter trata 400 como ambíguo enquanto o replay não foi homologado', async () => {
    const provider = new MercadoPagoOrdersProvider((async () => ({
      ok: false,
      status: 400,
      json: async () => ({ message: 'bad_request' }),
    })) as unknown as typeof fetch);
    await expect(
      provider.createOrder({
        accessToken: ACCESS_A,
        idempotencyKey: 'intent-a5',
        amountCents: 1000,
        currency: 'BRL',
        externalReference: 'intent-a5',
        description: 'Cobrança',
        items: [],
      }),
    ).rejects.toMatchObject({ code: 'CREATION_UNKNOWN' });
  });
});
