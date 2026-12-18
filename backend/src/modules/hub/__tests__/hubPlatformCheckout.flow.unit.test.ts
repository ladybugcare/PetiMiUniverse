/**
 * Testes de fluxo Fase 1A com mocks (sem sandbox MP / sem Postgres real).
 * Provam decisões de concorrência, claim e anti-dup — não chamadas reais ao provedor.
 */
import { randomUUID } from 'crypto';

const mockFrom = jest.fn();
const mockRpc = jest.fn();

jest.mock('../../../config/supabase.js', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockFrom(...args),
    rpc: (...args: unknown[]) => mockRpc(...args),
  },
}));

const mockCreatePreapproval = jest.fn();
const mockFetchPreapproval = jest.fn();
const mockCancelPreapproval = jest.fn();
const mockConfigured = jest.fn(() => true);
const mockCheckoutUrl = jest.fn((p: { init_point?: string; sandbox_init_point?: string }) => {
  return p.init_point || p.sandbox_init_point || null;
});
const mockAccessToken = jest.fn(() => 'TEST-token');

jest.mock('../hubMercadoPago.js', () => ({
  createMercadoPagoPreapproval: (...args: unknown[]) => mockCreatePreapproval(...args),
  fetchMercadoPagoPreapproval: (...args: unknown[]) => mockFetchPreapproval(...args),
  cancelMercadoPagoPreapproval: (...args: unknown[]) => mockCancelPreapproval(...args),
  mercadoPagoConfigured: () => mockConfigured(),
  mercadoPagoAccessToken: () => mockAccessToken(),
  mercadoPagoProviderEnvFromToken: () => 'test' as const,
  normalizeCheckoutPayerEmail: (email: string | null | undefined) =>
    String(email || '')
      .trim()
      .toLowerCase(),
  isDefinitiveMpCreateRejection: () => false,
  preapprovalCheckoutUrl: (...args: unknown[]) => mockCheckoutUrl(...(args as [never])),
  MercadoPagoApiError: class MercadoPagoApiError extends Error {
    httpStatus: number;
    constructor(message: string, httpStatus: number) {
      super(message);
      this.httpStatus = httpStatus;
    }
    get isDefinitiveClientRejection() {
      return this.httpStatus >= 400 && this.httpStatus < 500;
    }
  },
}));

const mockGetSub = jest.fn();
const mockCreatePending = jest.fn();

jest.mock('../hubSubscriptionService.js', () => {
  const actual = jest.requireActual('../hubSubscriptionService.js');
  return {
    ...actual,
    getClinicSubscription: (...args: unknown[]) => mockGetSub(...args),
    createPendingPlanSubscription: (...args: unknown[]) => mockCreatePending(...args),
    HubPlanError: actual.HubPlanError,
    chargeAmountCents: actual.chargeAmountCents,
  };
});

import {
  HubCheckoutBlockedError,
  HubCheckoutConflictError,
  runPlatformCheckout,
} from '../hubPlatformCheckout.js';

type Chain = {
  select: jest.Mock;
  eq: jest.Mock;
  in: jest.Mock;
  order: jest.Mock;
  limit: jest.Mock;
  maybeSingle: jest.Mock;
  single: jest.Mock;
  insert: jest.Mock;
  update: jest.Mock;
  upsert: jest.Mock;
};

function chain(result: { data?: unknown; error?: unknown } = { data: null, error: null }): Chain {
  const c: Chain = {
    select: jest.fn(),
    eq: jest.fn(),
    in: jest.fn(),
    order: jest.fn(),
    limit: jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue(result),
    single: jest.fn().mockResolvedValue(result),
    insert: jest.fn(),
    update: jest.fn(),
    upsert: jest.fn().mockResolvedValue({ data: null, error: null }),
  };
  c.select.mockReturnValue(c);
  c.eq.mockReturnValue(c);
  c.in.mockReturnValue(c);
  c.order.mockReturnValue(c);
  c.limit.mockReturnValue(c);
  c.insert.mockReturnValue(c);
  c.update.mockReturnValue(c);
  return c;
}

const planSolo = {
  id: 'a1000000-0000-4000-8000-000000000002',
  slug: 'solo',
  name: 'Essencial',
  monthly_price_cents: 14900,
  active: true,
};

const subBeta = {
  id: 'sub-1',
  clinic_id: 'clinic-1',
  base_plan_id: 'a1000000-0000-4000-8000-000000000001',
  status: 'beta',
  is_beta: true,
  beta_free_until: null,
  beta_discount_percent: null,
  override_monthly_cents: null,
  beta_notes: null,
  enabled_modules: ['hub_core', 'clinic', 'grooming', 'boarding'],
  started_at: new Date().toISOString(),
  canceled_at: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  mp_preapproval_id: null,
  pending_plan_id: null,
  current_period_end: null,
  hub_platform_plans: { slug: 'beta', name: 'Beta', max_units: null, max_users: null },
};

describe('runPlatformCheckout (mocks)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockConfigured.mockReturnValue(true);
    mockAccessToken.mockReturnValue('TEST-token');
    mockGetSub.mockResolvedValue(subBeta);
    process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-token';
  });

  it('dois checkouts concorrentes para planos diferentes: perdedor sem efeito comercial', async () => {
    const winnerIntent = {
      id: randomUUID(),
      clinic_id: 'clinic-1',
      subscription_id: 'sub-1',
      idempotency_key: 'key-winner',
      request_hash: 'hash-solo',
      plan_slug: 'solo',
      plan_id: planSolo.id,
      amount_cents: 14900,
      currency: 'BRL',
      billing_period: 'month',
      external_reference: 'hub_sub_intent_winner',
      provider_env: 'test',
      state: 'created',
      execution_token: null,
      mp_preapproval_id: null,
      init_point: null,
      sandbox_init_point: null,
      payer_email: 'a@b.com',
      last_error: null,
      mp_submitted_at: null,
      mp_confirmed_at: null,
      created_by_user_id: 'u1',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const { buildCheckoutRequestHash } = await import('../hubPlatformCheckout.js');
    winnerIntent.request_hash = buildCheckoutRequestHash({
      planSlug: 'solo',
      amountCents: 14900,
      billingPeriod: 'month',
      currency: 'BRL',
      providerEnv: 'test',
    });

    let subscriptionUpdates: Record<string, unknown>[] = [];

    mockFrom.mockImplementation((table: string) => {
      if (table === 'hub_platform_plans') {
        // loser pede growth
        return {
          select: () => ({
            eq: (_c: string, slug: string) => ({
              maybeSingle: async () => ({
                data:
                  slug === 'growth'
                    ? {
                        id: 'a1000000-0000-4000-8000-000000000003',
                        slug: 'growth',
                        name: 'Expansão',
                        monthly_price_cents: 29700,
                        active: true,
                      }
                    : planSolo,
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'clinic_hub_subscriptions') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: subBeta, error: null }),
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            subscriptionUpdates.push(payload);
            return { eq: jest.fn().mockResolvedValue({ data: null, error: null }) };
          },
        };
      }
      if (table === 'hub_platform_checkout_intents') {
        const c = chain({ data: winnerIntent, error: null });
        c.in = jest.fn().mockReturnValue(c);
        c.order = jest.fn().mockReturnValue(c);
        c.limit = jest.fn().mockReturnValue(c);
        c.eq = jest.fn().mockReturnValue(c);
        c.maybeSingle = jest.fn().mockResolvedValue({ data: winnerIntent, error: null });
        return c;
      }
      if (table === 'hub_platform_preapprovals') return chain({ data: null, error: null });
      return chain({ data: null, error: null });
    });

    await expect(
      runPlatformCheckout({
        clinicId: 'clinic-1',
        userId: 'u1',
        payerEmail: 'a@b.com',
        planSlug: 'growth',
        idempotencyKey: 'key-loser',
        backUrl: 'https://hub.example/assinatura',
      }),
    ).rejects.toBeInstanceOf(HubCheckoutBlockedError);

    expect(mockCreatePreapproval).not.toHaveBeenCalled();
    // Perdedor não pode ter gravado pending_plan_id do growth.
    expect(subscriptionUpdates.some((u) => u.pending_plan_id != null)).toBe(false);
  });

  it('rejeita mesma idempotency key com request_hash diferente (intent existente)', async () => {
    const existing = {
      id: randomUUID(),
      clinic_id: 'clinic-1',
      subscription_id: 'sub-1',
      idempotency_key: 'key-1',
      request_hash: 'hash-diferente',
      plan_slug: 'growth',
      plan_id: planSolo.id,
      amount_cents: 29700,
      currency: 'BRL',
      billing_period: 'month',
      external_reference: 'hub_sub_intent_abc',
      provider_env: 'test',
      state: 'created',
      execution_token: null,
      mp_preapproval_id: null,
      init_point: null,
      sandbox_init_point: null,
      payer_email: 'a@b.com',
      last_error: null,
      mp_submitted_at: null,
      mp_confirmed_at: null,
      created_by_user_id: 'u1',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    mockFrom.mockImplementation((table: string) => {
      if (table === 'hub_platform_plans') {
        return chain({ data: planSolo, error: null });
      }
      if (table === 'clinic_hub_subscriptions') {
        const c = chain({ data: null, error: null });
        c.update = jest.fn().mockReturnValue(chain({ data: null, error: null }));
        return c;
      }
      if (table === 'hub_platform_checkout_intents') {
        // inflight: null; by key: existing
        const c = chain({ data: null, error: null });
        let eqCount = 0;
        c.eq = jest.fn().mockImplementation(() => {
          eqCount += 1;
          return c;
        });
        c.in = jest.fn().mockReturnValue(c);
        c.order = jest.fn().mockReturnValue(c);
        c.limit = jest.fn().mockReturnValue(c);
        c.maybeSingle = jest.fn().mockImplementation(async () => {
          // primeira consulta inflight (clinic + in state) → null
          // depois by key → existing — heurística: se já chamou eq 2+ vezes com idempotency
          if (eqCount >= 2) return { data: existing, error: null };
          return { data: null, error: null };
        });
        return c;
      }
      if (table === 'hub_platform_preapprovals') {
        return chain({ data: null, error: null });
      }
      return chain({ data: null, error: null });
    });

    await expect(
      runPlatformCheckout({
        clinicId: 'clinic-1',
        userId: 'u1',
        payerEmail: 'a@b.com',
        planSlug: 'solo',
        idempotencyKey: 'key-1',
        backUrl: 'https://hub.example/assinatura',
      }),
    ).rejects.toBeInstanceOf(HubCheckoutConflictError);
    expect(mockCreatePreapproval).not.toHaveBeenCalled();
  });

  it('não repete POST quando intent já está mp_submitted', async () => {
    const submitted = {
      id: randomUUID(),
      clinic_id: 'clinic-1',
      subscription_id: 'sub-1',
      idempotency_key: 'key-2',
      request_hash: 'any',
      plan_slug: 'solo',
      plan_id: planSolo.id,
      amount_cents: 14900,
      currency: 'BRL',
      billing_period: 'month',
      external_reference: 'hub_sub_intent_xyz',
      provider_env: 'test',
      state: 'mp_submitted',
      execution_token: randomUUID(),
      mp_preapproval_id: null,
      init_point: null,
      sandbox_init_point: null,
      payer_email: 'a@b.com',
      last_error: null,
      mp_submitted_at: new Date().toISOString(),
      mp_confirmed_at: null,
      created_by_user_id: 'u1',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    mockFrom.mockImplementation((table: string) => {
      if (table === 'hub_platform_plans') return chain({ data: planSolo, error: null });
      if (table === 'clinic_hub_subscriptions') {
        const c = chain({ data: null, error: null });
        c.update = jest.fn().mockReturnValue(chain({ data: null, error: null }));
        return c;
      }
      if (table === 'hub_platform_checkout_intents') {
        const c = chain({ data: submitted, error: null });
        c.in = jest.fn().mockReturnValue(c);
        c.order = jest.fn().mockReturnValue(c);
        c.limit = jest.fn().mockReturnValue(c);
        c.eq = jest.fn().mockReturnValue(c);
        c.maybeSingle = jest.fn().mockResolvedValue({ data: submitted, error: null });
        return c;
      }
      if (table === 'hub_platform_preapprovals') return chain({ data: null, error: null });
      return chain({ data: null, error: null });
    });

    await expect(
      runPlatformCheckout({
        clinicId: 'clinic-1',
        userId: 'u1',
        payerEmail: 'a@b.com',
        planSlug: 'solo',
        idempotencyKey: 'key-other',
        backUrl: 'https://hub.example/assinatura',
      }),
    ).rejects.toBeInstanceOf(HubCheckoutBlockedError);
    expect(mockCreatePreapproval).not.toHaveBeenCalled();
  });

  it('claim vencedor chama MP uma vez com external_reference do intent', async () => {
    const intentId = randomUUID();
    const ext = `hub_sub_intent_${intentId.replace(/-/g, '')}`;
    const createdIntent = {
      id: intentId,
      clinic_id: 'clinic-1',
      subscription_id: 'sub-1',
      idempotency_key: 'key-ok',
      request_hash: null as string | null,
      plan_slug: 'solo',
      plan_id: planSolo.id,
      amount_cents: 14900,
      currency: 'BRL',
      billing_period: 'month',
      external_reference: ext,
      provider_env: 'test',
      state: 'created',
      execution_token: null,
      mp_preapproval_id: null,
      init_point: null,
      sandbox_init_point: null,
      payer_email: 'a@b.com',
      last_error: null,
      mp_submitted_at: null,
      mp_confirmed_at: null,
      created_by_user_id: 'u1',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    // Preenche hash real após import dinâmico do builder — recalcula no teste
    const { buildCheckoutRequestHash } = await import('../hubPlatformCheckout.js');
    createdIntent.request_hash = buildCheckoutRequestHash({
      planSlug: 'solo',
      amountCents: 14900,
      billingPeriod: 'month',
      currency: 'BRL',
      providerEnv: 'test',
    });

    const claimed = {
      ...createdIntent,
      state: 'mp_submitted',
      execution_token: randomUUID(),
      mp_submitted_at: new Date().toISOString(),
    };

    mockRpc.mockResolvedValue({ data: claimed, error: null });
    mockCreatePreapproval.mockResolvedValue({
      id: 'mp-1',
      status: 'pending',
      init_point: 'https://mp.example/pay',
      sandbox_init_point: 'https://sandbox.mp.example/pay',
      external_reference: ext,
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'hub_platform_plans') return chain({ data: planSolo, error: null });
      if (table === 'clinic_hub_subscriptions') {
        const c = chain({ data: null, error: null });
        c.update = jest.fn().mockReturnValue({
          eq: jest.fn().mockResolvedValue({ data: null, error: null }),
        });
        return c;
      }
      if (table === 'hub_platform_preapprovals') {
        const c = chain({ data: null, error: null });
        c.update = jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            eq: jest.fn().mockResolvedValue({ data: null, error: null }),
          }),
        });
        c.upsert = jest.fn().mockResolvedValue({ data: null, error: null });
        return c;
      }
      if (table === 'hub_platform_checkout_intents') {
        const c = chain({ data: null, error: null });
        c.in = jest.fn().mockReturnValue(c);
        c.order = jest.fn().mockReturnValue(c);
        c.limit = jest.fn().mockReturnValue(c);
        c.eq = jest.fn().mockReturnValue(c);
        // inflight null, byKey null, insert returns created, confirm update returns confirmed
        c.maybeSingle = jest
          .fn()
          .mockResolvedValueOnce({ data: null, error: null }) // inflight
          .mockResolvedValueOnce({ data: null, error: null }) // blocking preapproval path uses other table
          .mockResolvedValueOnce({ data: null, error: null }); // by key
        c.insert = jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            maybeSingle: jest.fn().mockResolvedValue({ data: createdIntent, error: null }),
          }),
        });
        c.update = jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnValue({
                  maybeSingle: jest.fn().mockResolvedValue({
                    data: {
                      ...claimed,
                      state: 'mp_confirmed',
                      mp_preapproval_id: 'mp-1',
                      init_point: 'https://mp.example/pay',
                      sandbox_init_point: 'https://sandbox.mp.example/pay',
                      mp_confirmed_at: new Date().toISOString(),
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        });
        return c;
      }
      return chain({ data: null, error: null });
    });

    const result = await runPlatformCheckout({
      clinicId: 'clinic-1',
      userId: 'u1',
      payerEmail: 'a@b.com',
      planSlug: 'solo',
      idempotencyKey: 'key-ok',
      backUrl: 'https://hub.example/assinatura',
    });

    expect(mockRpc).toHaveBeenCalledWith('hub_platform_claim_checkout_intent', {
      p_intent_id: intentId,
    });
    expect(mockCreatePreapproval).toHaveBeenCalledTimes(1);
    expect(mockCreatePreapproval.mock.calls[0][0].externalReference).toBe(ext);
    expect(result.preapproval_id).toBe('mp-1');
    expect(result.external_reference).toBe(ext);
  });
});
