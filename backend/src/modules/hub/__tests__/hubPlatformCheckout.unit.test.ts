import {
  buildCheckoutRequestHash,
  buildIntentExternalReference,
  CHARGEABLE_OR_PENDING_MP_STATUSES,
  mercadoPagoProviderEnv,
} from '../hubPlatformCheckout.js';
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

  it('provider_env distingue TEST- de produção', () => {
    const prev = process.env.MERCADOPAGO_ACCESS_TOKEN;
    process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-abc';
    expect(mercadoPagoProviderEnv()).toBe('test');
    process.env.MERCADOPAGO_ACCESS_TOKEN = 'APP_USR-abc';
    expect(mercadoPagoProviderEnv()).toBe('prod');
    delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    expect(mercadoPagoProviderEnv()).toBe('unknown');
    if (prev !== undefined) process.env.MERCADOPAGO_ACCESS_TOKEN = prev;
    else delete process.env.MERCADOPAGO_ACCESS_TOKEN;
  });
});

describe('stagePlanCheckout (Fase 1A — não zera mp)', () => {
  it('exporta função sem limpar ponteiro no contrato da assinatura (smoke de API)', () => {
    expect(typeof stagePlanCheckout).toBe('function');
  });
});
