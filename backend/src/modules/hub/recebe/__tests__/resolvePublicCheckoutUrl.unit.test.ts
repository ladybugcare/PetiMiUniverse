import { resolvePublicCheckoutUrl } from '../resolvePublicCheckoutUrl.js';

describe('resolvePublicCheckoutUrl', () => {
  const now = Date.parse('2026-06-15T12:00:00.000Z');

  it('devolve URL quando checkout_url e valid_until futuros', () => {
    expect(
      resolvePublicCheckoutUrl(
        {
          checkout_url: 'https://checkout.infinitepay.io/abc',
          valid_until: '2026-06-16T12:00:00.000Z',
        },
        now,
      ),
    ).toBe('https://checkout.infinitepay.io/abc');
  });

  it('retorna null sem intent', () => {
    expect(resolvePublicCheckoutUrl(null, now)).toBeNull();
    expect(resolvePublicCheckoutUrl(undefined, now)).toBeNull();
  });

  it('retorna null sem checkout_url', () => {
    expect(
      resolvePublicCheckoutUrl({ checkout_url: null, valid_until: '2026-06-16T12:00:00.000Z' }, now),
    ).toBeNull();
    expect(
      resolvePublicCheckoutUrl({ checkout_url: '', valid_until: '2026-06-16T12:00:00.000Z' }, now),
    ).toBeNull();
  });

  it('retorna null sem valid_until', () => {
    expect(
      resolvePublicCheckoutUrl(
        { checkout_url: 'https://checkout.infinitepay.io/abc', valid_until: null },
        now,
      ),
    ).toBeNull();
  });

  it('retorna null quando valid_until já passou', () => {
    expect(
      resolvePublicCheckoutUrl(
        {
          checkout_url: 'https://checkout.infinitepay.io/abc',
          valid_until: '2026-06-14T12:00:00.000Z',
        },
        now,
      ),
    ).toBeNull();
  });

  it('mantém o link Mercado Pago aberto mesmo depois da validade local', () => {
    expect(
      resolvePublicCheckoutUrl(
        {
          checkout_url: 'https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORD1',
          valid_until: '2026-06-14T12:00:00.000Z',
          provider: 'mercadopago',
          status: 'open',
        },
        now,
      ),
    ).toBe('https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORD1');
  });

  it('retorna null quando valid_until é exatamente agora', () => {
    expect(
      resolvePublicCheckoutUrl(
        {
          checkout_url: 'https://checkout.infinitepay.io/abc',
          valid_until: '2026-06-15T12:00:00.000Z',
        },
        now,
      ),
    ).toBeNull();
  });
});
