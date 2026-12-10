import crypto from 'crypto';

const MP_API = 'https://api.mercadopago.com';

export type MercadoPagoPreapproval = {
  id: string;
  status: string;
  init_point?: string;
  sandbox_init_point?: string;
  external_reference?: string | null;
  next_payment_date?: string | null;
  reason?: string;
};

export function mercadoPagoAccessToken(): string | null {
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN?.trim();
  return token || null;
}

export function mercadoPagoConfigured(): boolean {
  return Boolean(mercadoPagoAccessToken());
}

/**
 * Ambiente do provedor MP.
 * Preferir HUB_MP_PROVIDER_ENV=test|prod (staging com APP_USR de test_user).
 * Fallback: prefixo TEST- ⇒ test; demais ⇒ prod.
 */
export function mercadoPagoProviderEnvFromToken(
  token: string | null | undefined = mercadoPagoAccessToken(),
): 'test' | 'prod' | 'unknown' {
  const forced = (process.env.HUB_MP_PROVIDER_ENV || '').trim().toLowerCase();
  if (forced === 'test' || forced === 'prod') return forced;
  if (!token) return 'unknown';
  return token.startsWith('TEST-') ? 'test' : 'prod';
}

/** Manifest do Mercado Pago: id, request-id e ts, HMAC-SHA256 em hex. */
export function isValidMercadoPagoSignature(input: {
  signatureHeader: string | undefined;
  requestId: string | undefined;
  dataId: string | undefined;
  secret: string;
}): boolean {
  const header = input.signatureHeader?.trim();
  const dataId = input.dataId?.trim();
  if (!header || !dataId || !input.secret) return false;

  const parts = new Map<string, string>();
  for (const chunk of header.split(',')) {
    const eq = chunk.indexOf('=');
    if (eq <= 0) continue;
    parts.set(chunk.slice(0, eq).trim(), chunk.slice(eq + 1).trim());
  }
  const ts = parts.get('ts');
  const v1 = parts.get('v1');
  if (!ts || !v1 || !/^[0-9a-f]+$/i.test(v1)) return false;

  const id = /^[a-zA-Z0-9]+$/.test(dataId) ? dataId.toLowerCase() : dataId;
  const requestId = input.requestId?.trim() || '';
  const manifest = `id:${id};request-id:${requestId};ts:${ts};`;
  const expected = crypto.createHmac('sha256', input.secret).update(manifest).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(v1.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function webhookUrl(): string | undefined {
  const base = process.env.BACKEND_PUBLIC_URL?.trim().replace(/\/$/, '');
  if (!base) return undefined;
  return `${base}/api/public/mercadopago/webhook`;
}

export async function createMercadoPagoPreapproval(input: {
  reason: string;
  /** Referência imutável do checkout intent (Fase 1A). Legado antigo usava clinic_id. */
  externalReference: string;
  payerEmail: string;
  amountReais: number;
  backUrl: string;
  /**
   * Início da cobrança recorrente.
   * Contratação antecipada no trial: deve ser >= fim do trial (sem cobrança antes da expiração).
   */
  billingStartAt?: Date | string | null;
}): Promise<MercadoPagoPreapproval> {
  const token = mercadoPagoAccessToken();
  if (!token) {
    throw new Error('MERCADOPAGO_ACCESS_TOKEN não configurado');
  }
  const externalReference = String(input.externalReference || '').trim();
  if (!externalReference) {
    throw new Error('external_reference do checkout é obrigatório');
  }

  const minStart = Date.now() + 60_000;
  let startMs = minStart;
  if (input.billingStartAt) {
    const parsed = new Date(input.billingStartAt).getTime();
    if (!Number.isNaN(parsed)) startMs = Math.max(parsed, minStart);
  }
  const start = new Date(startMs).toISOString();
  const body: Record<string, unknown> = {
    reason: input.reason.slice(0, 256),
    external_reference: externalReference,
    payer_email: input.payerEmail,
    back_url: input.backUrl,
    status: 'pending',
    auto_recurring: {
      frequency: 1,
      frequency_type: 'months',
      start_date: start,
      transaction_amount: Number(input.amountReais.toFixed(2)),
      currency_id: 'BRL',
    },
  };
  const notification = webhookUrl();
  if (notification) body.notification_url = notification;

  // #region agent log
  const payerLocal = String(input.payerEmail || '').split('@')[0] || '';
  const payerDomain = String(input.payerEmail || '').includes('@')
    ? String(input.payerEmail).split('@')[1]
    : '';
  const debugPayloadPre = {
    sessionId: '6dfb09',
    runId: 'pre-fix',
    hypothesisId: 'A',
    location: 'hubMercadoPago.ts:createMercadoPagoPreapproval:pre',
    message: 'MP preapproval request (sanitized)',
    data: {
      payerLocal,
      payerDomain,
      providerEnv: mercadoPagoProviderEnvFromToken(token),
      amountReais: Number(input.amountReais.toFixed(2)),
      externalRefPrefix: externalReference.slice(0, 12),
      hasBillingStart: Boolean(input.billingStartAt),
    },
    timestamp: Date.now(),
  };
  console.warn('[hub-checkout-debug]', JSON.stringify(debugPayloadPre));
  fetch('http://127.0.0.1:7824/ingest/c1d20040-57dc-45b9-984b-05d663b766c8', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': '6dfb09' },
    body: JSON.stringify(debugPayloadPre),
  }).catch(() => {});
  // #endregion

  const res = await fetch(`${MP_API}/preapproval`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const data = (await res.json().catch(() => ({}))) as MercadoPagoPreapproval & {
    message?: string;
    error?: string;
    status?: number;
    cause?: Array<{ description?: string; code?: string }>;
  };
  if (!res.ok || !data.id) {
    const detail =
      data.cause?.map((c) => c.description).filter(Boolean).join('; ') ||
      data.message ||
      data.error ||
      `Mercado Pago respondeu ${res.status}`;
    // #region agent log
    const debugPayloadErr = {
      sessionId: '6dfb09',
      runId: 'pre-fix',
      hypothesisId: 'A',
      location: 'hubMercadoPago.ts:createMercadoPagoPreapproval:error',
      message: 'MP preapproval rejected',
      data: {
        httpStatus: res.status,
        mpMessage: data.message || null,
        mpError: data.error || null,
        mpCause: (data.cause || []).map((c) => ({
          code: c.code || null,
          description: c.description || null,
        })),
        detail,
        payerDomain,
        providerEnv: mercadoPagoProviderEnvFromToken(token),
      },
      timestamp: Date.now(),
    };
    console.error('[hub-checkout-debug]', JSON.stringify(debugPayloadErr));
    fetch('http://127.0.0.1:7824/ingest/c1d20040-57dc-45b9-984b-05d663b766c8', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': '6dfb09' },
      body: JSON.stringify(debugPayloadErr),
    }).catch(() => {});
    // #endregion
    throw new Error(detail);
  }
  return data;
}

export function preapprovalCheckoutUrl(preapproval: MercadoPagoPreapproval): string | null {
  const env = mercadoPagoProviderEnvFromToken();
  if (env === 'test') {
    return preapproval.sandbox_init_point || preapproval.init_point || null;
  }
  return preapproval.init_point || preapproval.sandbox_init_point || null;
}

export async function fetchMercadoPagoPreapproval(id: string): Promise<MercadoPagoPreapproval> {
  const token = mercadoPagoAccessToken();
  if (!token) throw new Error('MERCADOPAGO_ACCESS_TOKEN não configurado');
  const res = await fetch(`${MP_API}/preapproval/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json().catch(() => ({}))) as MercadoPagoPreapproval & { message?: string };
  if (!res.ok || !data.id) {
    throw new Error(data.message || `Mercado Pago respondeu ${res.status}`);
  }
  return data;
}

/** Cancela recorrência no MP (best-effort). Não lança se já estiver cancelled. */
export async function cancelMercadoPagoPreapproval(id: string): Promise<void> {
  const token = mercadoPagoAccessToken();
  if (!token) throw new Error('MERCADOPAGO_ACCESS_TOKEN não configurado');
  const res = await fetch(`${MP_API}/preapproval/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ status: 'cancelled' }),
  });
  if (res.ok) return;
  const data = (await res.json().catch(() => ({}))) as { message?: string; status?: string };
  const msg = String(data.message || '').toLowerCase();
  if (msg.includes('cancelled') || msg.includes('canceled') || data.status === 'cancelled') return;
  throw new Error(data.message || `Mercado Pago respondeu ${res.status} ao cancelar`);
}

export type MercadoPagoAuthorizedPayment = {
  id: string | number;
  preapproval_id?: string;
  status?: string;
  transaction_amount?: number;
  currency_id?: string;
  payment?: { id?: string | number; status?: string } | null;
  debit_date?: string | null;
  date_created?: string | null;
};

/** Busca faturas/cobranças autorizadas de uma assinatura (GET /authorized_payments/search). */
export async function searchMercadoPagoAuthorizedPayments(input: {
  preapprovalId: string;
  limit?: number;
}): Promise<MercadoPagoAuthorizedPayment[]> {
  const token = mercadoPagoAccessToken();
  if (!token) throw new Error('MERCADOPAGO_ACCESS_TOKEN não configurado');
  const params = new URLSearchParams({
    preapproval_id: input.preapprovalId,
    limit: String(input.limit ?? 20),
  });
  const res = await fetch(`${MP_API}/authorized_payments/search?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json().catch(() => ({}))) as {
    results?: MercadoPagoAuthorizedPayment[];
    message?: string;
  };
  if (!res.ok) {
    throw new Error(data.message || `Mercado Pago authorized_payments ${res.status}`);
  }
  return Array.isArray(data.results) ? data.results : [];
}

export async function fetchMercadoPagoAuthorizedPayment(
  id: string,
): Promise<MercadoPagoAuthorizedPayment> {
  const token = mercadoPagoAccessToken();
  if (!token) throw new Error('MERCADOPAGO_ACCESS_TOKEN não configurado');
  const res = await fetch(`${MP_API}/authorized_payments/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json().catch(() => ({}))) as MercadoPagoAuthorizedPayment & {
    message?: string;
  };
  if (!res.ok || data.id == null) {
    throw new Error(data.message || `Mercado Pago authorized_payment ${res.status}`);
  }
  return data;
}

/** Pagamento individual aprovado? */
export function isAuthorizedPaymentApproved(row: MercadoPagoAuthorizedPayment): boolean {
  const st = String(row.status || '').toLowerCase();
  const paySt = String(row.payment?.status || '').toLowerCase();
  if (paySt === 'approved') return true;
  // Alguns payloads usam processed + payment approved; processed sozinho não basta.
  if (st === 'processed' && (paySt === 'approved' || paySt === 'accredited')) return true;
  return false;
}
