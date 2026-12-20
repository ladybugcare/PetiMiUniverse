import { InfinitePayProvider } from '../providers/infinitePayProvider.js';

describe('InfinitePayProvider', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('monta payload com single_payment e valid_until', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ url: 'https://checkout.example/x' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const p = new InfinitePayProvider();
    const res = await p.createCheckoutLink({
      orderNsu: 'order-1',
      amountCents: 1500,
      description: 'Teste',
      items: [{ quantity: 1, priceCents: 1500, description: 'Teste' }],
      webhookUrl: 'https://api/webhook',
      validUntilIso: '2026-12-31T23:59:59-03:00',
      singlePayment: true,
      handle: 'loja',
      apiKey: 'inchk_abc',
    });

    expect(res.checkoutUrl).toContain('https://');
    const call = (fetchMock as unknown as jest.Mock).mock.calls[0];
    const body = JSON.parse(String(call[1].body));
    expect(body.options.single_payment).toBe(true);
    expect(body.options.valid_until).toBeTruthy();
    expect(body.items[0].price).toBe(1500);
    expect(body.redirect_url).toBeUndefined();
    expect(call[1].headers['X-Api-Key']).toBe('inchk_abc');
  });

  it('inclui redirect_url só quando informado', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ url: 'https://checkout.example/x' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const p = new InfinitePayProvider();
    await p.createCheckoutLink({
      orderNsu: 'order-2',
      amountCents: 1000,
      description: 'Teste',
      items: [{ quantity: 1, priceCents: 1000, description: 'Teste' }],
      redirectUrl: 'https://hub/retorno',
      webhookUrl: 'https://api/webhook',
      validUntilIso: '2026-12-31T23:59:59-03:00',
      singlePayment: true,
      handle: 'loja',
      apiKey: 'inchk_abc',
    });

    const body = JSON.parse(String((fetchMock as unknown as jest.Mock).mock.calls[0][1].body));
    expect(body.redirect_url).toBe('https://hub/retorno');
  });

  it('createCheckoutLinkFromExactPayload reenvia o mesmo body', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ url: 'https://checkout.example/y', slug: 'abc' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const exact = {
      handle: 'loja',
      order_nsu: 'same-order',
      items: [{ quantity: 1, price: 1000, description: 'X' }],
      options: { single_payment: true, valid_until: '2030-01-01T00:00:00Z' },
    };
    const p = new InfinitePayProvider();
    const res = await p.createCheckoutLinkFromExactPayload({
      apiKey: 'inchk_abc',
      requestPayload: exact,
    });
    expect(res.checkoutUrl).toContain('https://');
    expect(res.slug).toBe('abc');
    const body = JSON.parse(String((fetchMock as unknown as jest.Mock).mock.calls[0][1].body));
    expect(body).toEqual(exact);
  });

  it('expõe capabilities de checkout e InfiniteTap', () => {
    const p = new InfinitePayProvider();
    expect(p.capabilities).toEqual(['checkout_link', 'infinite_tap']);
    const deeplink = p.buildInfiniteTapDeeplink({
      amountCents: 100,
      paymentMethod: 'credit',
      installments: 1,
      orderId: 'o1',
      resultUrl: 'https://hub/retorno',
    });
    expect(deeplink).toContain('infinitepaydash://infinitetap-app');
  });

  it('payment_check interpreta paid', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        paid: true,
        amount: 1000,
        paid_amount: 1010,
        installments: 1,
        capture_method: 'pix',
      }),
    })) as unknown as typeof fetch;

    const p = new InfinitePayProvider();
    const check = await p.paymentCheck({
      handle: 'loja',
      apiKey: 'inchk_abc',
      orderNsu: 'o',
      transactionNsu: 't',
      slug: 's',
    });
    expect(check.paid).toBe(true);
    expect(check.amountCents).toBe(1000);
    expect(check.paidAmountCents).toBe(1010);
    expect(check.captureMethod).toBe('pix');
  });
});
