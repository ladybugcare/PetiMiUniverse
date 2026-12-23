/**
 * Adapter Mercado Pago Checkout Pro via Orders.
 * Usa somente o access token OAuth do estabelecimento.
 * Preferences não entra neste adapter. Sem marketplace_fee.
 */

export const MERCADO_PAGO_ORDERS_API_BASE = 'https://api.mercadopago.com';

export type MercadoPagoOrderItem = {
  title: string;
  quantity: number;
  unit_price: string;
};

export type MercadoPagoCreateOrderInput = {
  accessToken: string;
  idempotencyKey: string;
  amountCents: number;
  currency: string;
  externalReference: string;
  description: string;
  items: MercadoPagoOrderItem[];
  payerEmail?: string | null;
  expectedUserId?: string | null;
};

export type MercadoPagoOrderResult = {
  orderId: string;
  status: string;
  checkoutUrl: string;
  externalReference: string | null;
  totalAmount: string | null;
  userId: string | null;
  raw: Record<string, unknown>;
  requestPayload: Record<string, unknown>;
};

export type MercadoPagoOrdersHttp = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function fail(message: string, status: number, code: string, extra?: Record<string, unknown>): never {
  throw Object.assign(new Error(message), { status, code, ...extra });
}

export function formatMercadoPagoAmountFromCents(amountCents: number): string {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    fail('Valor da cobrança inválido', 400, 'RECEBE_MP_AMOUNT_INVALID');
  }
  return (amountCents / 100).toFixed(2);
}

export function assertMercadoPagoCurrency(currency: string): 'BRL' {
  if (String(currency || '').trim().toUpperCase() !== 'BRL') {
    fail('A cobrança Mercado Pago aceita somente real (BRL)', 400, 'RECEBE_MP_CURRENCY_INVALID');
  }
  return 'BRL';
}

export function buildMercadoPagoOrderPayload(input: {
  amountCents: number;
  currency: string;
  externalReference: string;
  description: string;
  items: MercadoPagoOrderItem[];
  payerEmail?: string | null;
}): Record<string, unknown> {
  assertMercadoPagoCurrency(input.currency);
  const totalAmount = formatMercadoPagoAmountFromCents(input.amountCents);
  const description = String(input.description || 'Cobrança').trim().slice(0, 120) || 'Cobrança';
  const items =
    input.items.length > 0
      ? input.items
      : [{ title: description, quantity: 1, unit_price: totalAmount }];

  const payload: Record<string, unknown> = {
    type: 'online',
    processing_mode: 'manual',
    total_amount: totalAmount,
    external_reference: input.externalReference,
    description,
    items: items.map((item) => ({
      title: String(item.title || description).slice(0, 120),
      quantity: item.quantity,
      unit_price: item.unit_price,
    })),
  };

  const email = String(input.payerEmail || '').trim();
  if (email) payload.payer = { email };

  if ('marketplace_fee' in payload) {
    fail('A cobrança Mercado Pago não envia comissão', 500, 'RECEBE_MP_FEE_FORBIDDEN');
  }
  return payload;
}

export function parseMercadoPagoOrderResponse(
  rawInput: unknown,
  expected: { amountCents: number; externalReference: string; expectedUserId?: string | null },
): Omit<MercadoPagoOrderResult, 'raw' | 'requestPayload'> {
  const raw = asRecord(rawInput);
  const orderId = String(raw.id || '').trim();
  const checkoutUrl = String(raw.checkout_url || '').trim();
  if (!orderId) {
    fail('O Mercado Pago não devolveu o identificador da cobrança', 502, 'RECEBE_MP_ORDER_ID_MISSING');
  }
  if (!/^https:\/\//i.test(checkoutUrl)) {
    fail('O Mercado Pago não devolveu o link de checkout', 502, 'RECEBE_MP_CHECKOUT_URL_MISSING');
  }

  const expectedAmount = formatMercadoPagoAmountFromCents(expected.amountCents);
  if (raw.total_amount != null && String(raw.total_amount) !== expectedAmount) {
    const numeric = Number(raw.total_amount);
    if (!Number.isFinite(numeric) || numeric.toFixed(2) !== expectedAmount) {
      fail('O valor devolvido pelo provedor não confere com a cobrança', 409, 'RECEBE_MP_AMOUNT_MISMATCH');
    }
  }
  const returnedCurrency = raw.currency ?? raw.currency_id;
  if (returnedCurrency != null && String(returnedCurrency).toUpperCase() !== 'BRL') {
    fail('A moeda devolvida pelo provedor não confere com a cobrança', 409, 'RECEBE_MP_CURRENCY_MISMATCH');
  }
  if (
    raw.external_reference != null &&
    String(raw.external_reference) !== expected.externalReference
  ) {
    fail('A referência devolvida pelo provedor não confere com a cobrança', 409, 'RECEBE_MP_REFERENCE_MISMATCH');
  }
  if (expected.expectedUserId && raw.user_id != null && String(raw.user_id) !== String(expected.expectedUserId)) {
    fail('A conta recebedora devolvida pelo provedor não confere', 409, 'RECEBE_MP_ACCOUNT_MISMATCH');
  }

  return {
    orderId,
    status: String(raw.status || ''),
    checkoutUrl,
    externalReference: raw.external_reference != null ? String(raw.external_reference) : null,
    totalAmount: raw.total_amount != null ? String(raw.total_amount) : null,
    userId: raw.user_id != null ? String(raw.user_id) : null,
  };
}

function publicProviderError(status: number): { message: string; code: string; definitive: boolean } {
  if (status === 401 || status === 403) {
    return {
      message: 'A conexão com o Mercado Pago precisa ser renovada.',
      code: 'RECEBE_MP_CREDENTIAL_EXPIRED',
      definitive: true,
    };
  }
  if (status === 408 || status >= 500 || status === 0) {
    return {
      message: 'Não foi possível confirmar se a cobrança foi criada. Tente de novo em instantes.',
      code: 'CREATION_UNKNOWN',
      definitive: false,
    };
  }
  // Sem homologação do replay, 4xx que não seja credencial também permanece ambíguo:
  // o Hub não assume que a Order deixou de existir só porque a resposta foi recusada.
  return {
    message: 'Não foi possível confirmar se a cobrança foi criada. Tente de novo em instantes.',
    code: 'CREATION_UNKNOWN',
    definitive: false,
  };
}

export class MercadoPagoOrdersProvider {
  readonly id = 'mercadopago' as const;
  readonly capabilities = ['checkout_link'] as const;

  constructor(
    private readonly http: MercadoPagoOrdersHttp = fetch,
    private readonly apiBase: string = MERCADO_PAGO_ORDERS_API_BASE,
  ) {}

  async createOrder(input: MercadoPagoCreateOrderInput): Promise<MercadoPagoOrderResult> {
    if (!String(input.accessToken || '').trim()) {
      fail('Credencial do estabelecimento ausente', 409, 'RECEBE_MP_CREDENTIAL_MISSING');
    }
    if (!String(input.idempotencyKey || '').trim()) {
      fail('Chave de idempotência ausente', 500, 'RECEBE_MP_IDEMPOTENCY_MISSING');
    }
    const requestPayload = buildMercadoPagoOrderPayload(input);
    let response: Response;
    try {
      response = await this.http(`${this.apiBase}/v1/orders`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          'Content-Type': 'application/json',
          'X-Idempotency-Key': input.idempotencyKey,
        },
        body: JSON.stringify(requestPayload),
      });
    } catch (error) {
      fail(
        'Não foi possível confirmar se a cobrança foi criada. Tente de novo em instantes.',
        503,
        'CREATION_UNKNOWN',
        { cause: error },
      );
    }

    const raw = asRecord(await response.json().catch(() => ({})));
    if (!response.ok) {
      const mapped = publicProviderError(response.status);
      fail(mapped.message, mapped.definitive ? response.status : 503, mapped.code, {
        provider_status: response.status,
      });
    }

    const parsed = parseMercadoPagoOrderResponse(raw, {
      amountCents: input.amountCents,
      externalReference: input.externalReference,
      expectedUserId: input.expectedUserId,
    });
    return { ...parsed, raw, requestPayload };
  }

  async getOrder(input: {
    accessToken: string;
    orderId: string;
    amountCents?: number;
    externalReference?: string;
    expectedUserId?: string | null;
  }): Promise<MercadoPagoOrderResult> {
    if (!String(input.accessToken || '').trim()) {
      fail('Credencial do estabelecimento ausente', 409, 'RECEBE_MP_CREDENTIAL_MISSING');
    }
    const orderId = String(input.orderId || '').trim();
    if (!orderId) fail('Identificador da cobrança ausente', 409, 'RECEBE_MP_ORDER_ID_MISSING');

    let response: Response;
    try {
      response = await this.http(`${this.apiBase}/v1/orders/${encodeURIComponent(orderId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${input.accessToken}` },
      });
    } catch (error) {
      fail(
        'Não foi possível consultar a cobrança agora. Tente de novo em instantes.',
        503,
        'RECEBE_MP_CONSULT_UNKNOWN',
        { cause: error },
      );
    }

    const raw = asRecord(await response.json().catch(() => ({})));
    if (!response.ok) {
      const mapped = publicProviderError(response.status);
      fail(
        mapped.code === 'CREATION_UNKNOWN'
          ? 'Não foi possível consultar a cobrança agora. Tente de novo em instantes.'
          : mapped.message,
        mapped.definitive ? response.status : 503,
        mapped.code === 'CREATION_UNKNOWN' ? 'RECEBE_MP_CONSULT_UNKNOWN' : mapped.code,
      );
    }

    const parsed = parseMercadoPagoOrderResponse(raw, {
      amountCents:
        input.amountCents ?? (Math.round(Number(raw.total_amount || 0) * 100) || 1),
      externalReference: input.externalReference || String(raw.external_reference || orderId),
      expectedUserId: input.expectedUserId,
    });
    return { ...parsed, raw, requestPayload: {} };
  }
}
