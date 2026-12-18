import {
  buildCheckoutRequestHash,
  buildIntentExternalReference,
  CHARGEABLE_OR_PENDING_MP_STATUSES,
  mercadoPagoProviderEnv,
} from '../hubPlatformCheckout.js';
import {
  clampMercadoPagoAuthorizedPaymentsLimit,
  humanizeMercadoPagoCheckoutError,
  isDefinitiveMpCreateRejection,
  resolveCheckoutPayerEmail,
} from '../hubMercadoPago.js';
import { stagePlanCheckout } from '../hubSubscriptionService.js';

describe('hubPlatformCheckout helpers (Fase 1A)', () => {
  it('request_hash muda quando plano ou valor mudam', () => {
    const a = buildCheckoutRequestHash({
      planSlug: 'solo',
      amountCents: 14900,
      billingPeriod: 'month',
      currency: 'BRL',
      providerEnv: 'test',
    });
    const b = buildCheckoutRequestHash({
      planSlug: 'solo',
      amountCents: 14900,
      billingPeriod: 'month',
      currency: 'BRL',
      providerEnv: 'test',
    });
    const c = buildCheckoutRequestHash({
      planSlug: 'growth',
      amountCents: 14900,
      billingPeriod: 'month',
      currency: 'BRL',
      providerEnv: 'test',
    });
    const d = buildCheckoutRequestHash({
      planSlug: 'solo',
      amountCents: 29700,
      billingPeriod: 'month',
      currency: 'BRL',
      providerEnv: 'test',
    });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
  });

  it('request_hash é case-insensitive no slug e currency', () => {
    const a = buildCheckoutRequestHash({
      planSlug: 'Solo',
      amountCents: 100,
      billingPeriod: 'month',
      currency: 'brl',
      providerEnv: 'test',
    });
    const b = buildCheckoutRequestHash({
      planSlug: 'solo',
      amountCents: 100,
      billingPeriod: 'month',
      currency: 'BRL',
      providerEnv: 'test',
    });
    expect(a).toBe(b);
  });

  it('external_reference do intent é estável e prefixado', () => {
    const id = 'a1000000-0000-4000-8000-000000000099';
    expect(buildIntentExternalReference(id)).toBe(
      'hub_sub_intent_a1000000000040008000000000000099',
    );
  });

  it('status pending/authorized/paused bloqueiam nova criação', () => {
    expect(CHARGEABLE_OR_PENDING_MP_STATUSES.has('pending')).toBe(true);
    expect(CHARGEABLE_OR_PENDING_MP_STATUSES.has('authorized')).toBe(true);
    expect(CHARGEABLE_OR_PENDING_MP_STATUSES.has('paused')).toBe(true);
    expect(CHARGEABLE_OR_PENDING_MP_STATUSES.has('cancelled')).toBe(false);
  });

  it('provider_env distingue TEST- de produção e honra HUB_MP_PROVIDER_ENV', () => {
    const prevToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
    const prevEnv = process.env.HUB_MP_PROVIDER_ENV;
    delete process.env.HUB_MP_PROVIDER_ENV;
    process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-abc';
    expect(mercadoPagoProviderEnv()).toBe('test');
    process.env.MERCADOPAGO_ACCESS_TOKEN = 'APP_USR-abc';
    expect(mercadoPagoProviderEnv()).toBe('prod');
    process.env.HUB_MP_PROVIDER_ENV = 'test';
    expect(mercadoPagoProviderEnv()).toBe('test');
    delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    delete process.env.HUB_MP_PROVIDER_ENV;
    expect(mercadoPagoProviderEnv()).toBe('unknown');
    if (prevToken !== undefined) process.env.MERCADOPAGO_ACCESS_TOKEN = prevToken;
    else delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    if (prevEnv !== undefined) process.env.HUB_MP_PROVIDER_ENV = prevEnv;
    else delete process.env.HUB_MP_PROVIDER_ENV;
  });

  it('resolveCheckoutPayerEmail só troca em TEST + homolog + env', () => {
    const prevToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
    const prevEnv = process.env.HUB_MP_PROVIDER_ENV;
    const prevPayer = process.env.HUB_MP_HOMOLOG_PAYER_EMAIL;
    const account = 'diana.paixao@petmi.staging';
    const buyer = 'TESTUSER_buyer@testuser.com';

    process.env.HUB_MP_PROVIDER_ENV = 'test';
    process.env.HUB_MP_HOMOLOG_PAYER_EMAIL = buyer;
    expect(resolveCheckoutPayerEmail({ accountEmail: account, isHomologClinic: true })).toBe(buyer);
    expect(resolveCheckoutPayerEmail({ accountEmail: account, isHomologClinic: false })).toBe(
      account,
    );

    delete process.env.HUB_MP_HOMOLOG_PAYER_EMAIL;
    expect(resolveCheckoutPayerEmail({ accountEmail: account, isHomologClinic: true })).toBe(
      account,
    );

    process.env.HUB_MP_HOMOLOG_PAYER_EMAIL = buyer;
    process.env.HUB_MP_PROVIDER_ENV = 'prod';
    expect(resolveCheckoutPayerEmail({ accountEmail: account, isHomologClinic: true })).toBe(
      account,
    );

    if (prevToken !== undefined) process.env.MERCADOPAGO_ACCESS_TOKEN = prevToken;
    else delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    if (prevEnv !== undefined) process.env.HUB_MP_PROVIDER_ENV = prevEnv;
    else delete process.env.HUB_MP_PROVIDER_ENV;
    if (prevPayer !== undefined) process.env.HUB_MP_HOMOLOG_PAYER_EMAIL = prevPayer;
    else delete process.env.HUB_MP_HOMOLOG_PAYER_EMAIL;
  });

  it('resolveCheckoutPayerEmail prefere requestedPayerEmail em produção', () => {
    const prevToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
    const prevEnv = process.env.HUB_MP_PROVIDER_ENV;
    process.env.HUB_MP_PROVIDER_ENV = 'prod';
    const account = 'admin@clinica.com';
    const payer = 'financeiro@clinica.com';
    expect(
      resolveCheckoutPayerEmail({
        accountEmail: account,
        requestedPayerEmail: payer,
        isHomologClinic: false,
      }),
    ).toBe(payer);
    expect(
      resolveCheckoutPayerEmail({
        accountEmail: account,
        requestedPayerEmail: '  ',
        isHomologClinic: false,
      }),
    ).toBe(account);
    if (prevToken !== undefined) process.env.MERCADOPAGO_ACCESS_TOKEN = prevToken;
    else delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    if (prevEnv !== undefined) process.env.HUB_MP_PROVIDER_ENV = prevEnv;
    else delete process.env.HUB_MP_PROVIDER_ENV;
  });

  it('isDefinitiveMpCreateRejection reconhece payer/collector e marca 4xx', () => {
    expect(
      isDefinitiveMpCreateRejection('Both payer and collector must be real or test users'),
    ).toBe(true);
    expect(isDefinitiveMpCreateRejection('[mp_client_4xx] invalid payer')).toBe(true);
    expect(isDefinitiveMpCreateRejection('timeout contacting MP')).toBe(false);
    expect(isDefinitiveMpCreateRejection(null)).toBe(false);
  });

  it('humanizeMercadoPagoCheckoutError esconde jargão de sandbox', () => {
    expect(humanizeMercadoPagoCheckoutError('Both payer and collector must be real or test users')).toMatch(
      /ambiente de testes/i,
    );
    expect(humanizeMercadoPagoCheckoutError('[mp_client_4xx] invalid payer')).toMatch(/rejeitou/i);
    expect(humanizeMercadoPagoCheckoutError('timeout contacting MP')).toBe('timeout contacting MP');
  });

  it('clampMercadoPagoAuthorizedPaymentsLimit respeita o teto 12 da API MP', () => {
    expect(clampMercadoPagoAuthorizedPaymentsLimit(30)).toBe(12);
    expect(clampMercadoPagoAuthorizedPaymentsLimit(20)).toBe(12);
    expect(clampMercadoPagoAuthorizedPaymentsLimit(10)).toBe(10);
    expect(clampMercadoPagoAuthorizedPaymentsLimit(undefined)).toBe(12);
    expect(clampMercadoPagoAuthorizedPaymentsLimit(0)).toBe(12);
  });
});

describe('stagePlanCheckout (Fase 1A — não zera mp)', () => {
  it('exporta função sem limpar ponteiro no contrato da assinatura (smoke de API)', () => {
    expect(typeof stagePlanCheckout).toBe('function');
  });
});
