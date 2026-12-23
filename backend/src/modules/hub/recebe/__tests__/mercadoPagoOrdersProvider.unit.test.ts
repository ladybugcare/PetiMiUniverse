import {
  MercadoPagoOrdersProvider,
  buildMercadoPagoOrderPayload,
  parseMercadoPagoOrderResponse,
} from '../providers/mercadoPagoOrdersProvider.js';

const ACCESS = 'oauth-access-clinic-a-not-real';
const CHECKOUT = 'https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORDTESTA4';

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('MercadoPagoOrdersProvider', () => {
  it('monta Orders sem marketplace_fee e sem e-mail quando o tutor não tem e-mail', () => {
    const payload = buildMercadoPagoOrderPayload({
      amountCents: 1500,
      currency: 'BRL',
      externalReference: 'intent-1',
      description: 'Cobrança comanda',
      items: [{ title: 'Consulta', quantity: 1, unit_price: '15.00' }],
    });
    expect(payload.type).toBe('online');
    expect(payload.processing_mode).toBe('manual');
    expect(payload.total_amount).toBe('15.00');
    expect(payload).not.toHaveProperty('marketplace_fee');
    expect(payload).not.toHaveProperty('payer');
    expect(JSON.stringify(payload)).not.toContain('marketplace_fee');
  });

  it('inclui payer.email só quando o tutor tem e-mail', () => {
    const payload = buildMercadoPagoOrderPayload({
      amountCents: 1000,
      currency: 'BRL',
      externalReference: 'intent-2',
      description: 'Cobrança',
      items: [{ title: 'Item', quantity: 1, unit_price: '10.00' }],
      payerEmail: 'tutor@example.test',
    });
    expect(payload.payer).toEqual({ email: 'tutor@example.test' });
  });

  it('recusa moeda diferente de BRL e não inventa checkout_url', () => {
    expect(() =>
      buildMercadoPagoOrderPayload({
        amountCents: 1000,
        currency: 'USD',
        externalReference: 'x',
        description: 'x',
        items: [],
      }),
    ).toThrow(/BRL/);
    expect(() =>
      parseMercadoPagoOrderResponse(
        { id: 'ORD1', total_amount: '10.00' },
        { amountCents: 1000, externalReference: 'x' },
      ),
    ).toThrow(/link de checkout/);
    expect(() =>
      parseMercadoPagoOrderResponse(
        { id: 'ORD1', checkout_url: CHECKOUT, total_amount: '10.00', currency: 'USD' },
        { amountCents: 1000, externalReference: 'x' },
      ),
    ).toThrow(/moeda/);
  });

  it('cria Order com token do estabelecimento e chave de idempotência', async () => {
    const http = jest.fn(async (_url: unknown, _init?: RequestInit) =>
      jsonResponse(201, {
        id: 'ORDTESTA4',
        status: 'created',
        checkout_url: CHECKOUT,
        total_amount: '10.00',
        external_reference: 'intent-3',
        user_id: '3818300685',
        currency: 'BRL',
      }),
    );
    const provider = new MercadoPagoOrdersProvider(http as unknown as typeof fetch);
    const created = await provider.createOrder({
      accessToken: ACCESS,
      idempotencyKey: 'intent-3',
      amountCents: 1000,
      currency: 'BRL',
      externalReference: 'intent-3',
      description: 'Cobrança',
      items: [{ title: 'Item', quantity: 1, unit_price: '10.00' }],
      expectedUserId: '3818300685',
    });
    expect(created.orderId).toBe('ORDTESTA4');
    expect(created.checkoutUrl).toBe(CHECKOUT);
    expect(created.status).toBe('created');
    const call = http.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(call[0])).toBe('https://api.mercadopago.com/v1/orders');
    expect(call[1].headers).toMatchObject({
      Authorization: `Bearer ${ACCESS}`,
      'X-Idempotency-Key': 'intent-3',
    });
    expect(String(call[1].body)).not.toContain('marketplace_fee');
    expect(JSON.stringify(call[1].headers)).not.toContain('billing');
  });

  it('consulta Order sem liquidar pagamento', async () => {
    const http = jest.fn(async (_url: unknown, _init?: RequestInit) =>
      jsonResponse(200, {
        id: 'ORDTESTA4',
        status: 'created',
        checkout_url: CHECKOUT,
        total_amount: '10.00',
        external_reference: 'intent-3',
        user_id: '3818300685',
      }),
    );
    const provider = new MercadoPagoOrdersProvider(http as unknown as typeof fetch);
    const consulted = await provider.getOrder({
      accessToken: ACCESS,
      orderId: 'ORDTESTA4',
      amountCents: 1000,
      externalReference: 'intent-3',
      expectedUserId: '3818300685',
    });
    expect(consulted.status).toBe('created');
    expect(String((http.mock.calls[0] as unknown as [string])[0])).toContain('/v1/orders/ORDTESTA4');
  });

  it('timeout e HTTP 500 ficam ambíguos; 401 pede renovação sem detalhe interno', async () => {
    const timeoutProvider = new MercadoPagoOrdersProvider((async () => {
      throw new Error('network');
    }) as unknown as typeof fetch);
    await expect(
      timeoutProvider.createOrder({
        accessToken: ACCESS,
        idempotencyKey: 'k',
        amountCents: 1000,
        currency: 'BRL',
        externalReference: 'k',
        description: 'x',
        items: [],
      }),
    ).rejects.toMatchObject({ code: 'CREATION_UNKNOWN' });

    const serverProvider = new MercadoPagoOrdersProvider((async () => jsonResponse(500, { message: 'boom' })) as unknown as typeof fetch);
    await expect(
      serverProvider.createOrder({
        accessToken: ACCESS,
        idempotencyKey: 'k',
        amountCents: 1000,
        currency: 'BRL',
        externalReference: 'k',
        description: 'x',
        items: [],
      }),
    ).rejects.toMatchObject({ code: 'CREATION_UNKNOWN' });

    const unauthorized = new MercadoPagoOrdersProvider((async () =>
      jsonResponse(401, { message: 'invalid_credentials', error: 'unauthorized' })) as unknown as typeof fetch);
    await expect(
      unauthorized.createOrder({
        accessToken: ACCESS,
        idempotencyKey: 'k',
        amountCents: 1000,
        currency: 'BRL',
        externalReference: 'k',
        description: 'x',
        items: [],
      }),
    ).rejects.toMatchObject({
      code: 'RECEBE_MP_CREDENTIAL_EXPIRED',
      message: 'A conexão com o Mercado Pago precisa ser renovada.',
    });
  });

  it('recusa valor divergente e não trata created como pago', () => {
    expect(() =>
      parseMercadoPagoOrderResponse(
        { id: 'ORD1', checkout_url: CHECKOUT, total_amount: '99.00', status: 'created' },
        { amountCents: 1000, externalReference: 'x' },
      ),
    ).toThrow(/valor/);
    const parsed = parseMercadoPagoOrderResponse(
      { id: 'ORD1', checkout_url: CHECKOUT, total_amount: '10.00', status: 'created' },
      { amountCents: 1000, externalReference: 'x' },
    );
    expect(parsed.status).toBe('created');
    expect(parsed.status).not.toBe('paid');
  });
});
