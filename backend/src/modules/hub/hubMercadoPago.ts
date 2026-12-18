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

/** Erro da API MP com status HTTP — 4xx = rejeição definitiva (nada criado). */
export class MercadoPagoApiError extends Error {
  readonly httpStatus: number;

  constructor(message: string, httpStatus: number) {
    super(message);
    this.name = 'MercadoPagoApiError';
    this.httpStatus = httpStatus;
  }

  get isDefinitiveClientRejection(): boolean {
    return this.httpStatus >= 400 && this.httpStatus < 500;
  }
}

/** Normaliza e-mail do pagador para comparação (trim + lower). */
export function normalizeCheckoutPayerEmail(email: string | null | undefined): string {
  return String(email || '').trim().toLowerCase();
}

/**
 * Resolve o payer_email enviado ao MP.
 * Preferência: e-mail informado no checkout (responsável financeiro) → e-mail da conta Hub.
 * Em TEST + clínica de homologação, HUB_MP_HOMOLOG_PAYER_EMAIL ainda sobrescreve (buyer de test_user).
 * Nunca altera o cadastro do usuário no Hub.
 */
export function resolveCheckoutPayerEmail(input: {
  accountEmail: string;
  /** E-mail do pagador informado no drawer (opcional). */
  requestedPayerEmail?: string | null;
  isHomologClinic: boolean;
}): string {
  const requested = String(input.requestedPayerEmail || '').trim();
  const account = String(input.accountEmail || '').trim();
  const base = requested || account;
  if (!base) return base;
  if (mercadoPagoProviderEnvFromToken() !== 'test') return base;
  if (!input.isHomologClinic) return base;
  const override = String(process.env.HUB_MP_HOMOLOG_PAYER_EMAIL || '').trim();
  return override || base;
}

/** Mensagens / marcas de rejeição MP em que sabemos que o preapproval não foi criado. */
export function isDefinitiveMpCreateRejection(lastError: string | null | undefined): boolean {
  const msg = String(lastError || '');
  if (!msg) return false;
  if (msg.includes('[mp_client_4xx]')) return true;
  if (/both payer and collector must be real or test users/i.test(msg)) return true;
  return false;
}

/** Erros brutos do MP → texto seguro para o CADMIN (sem jargão de sandbox). */
export function humanizeMercadoPagoCheckoutError(raw: string | null | undefined): string {
  const msg = String(raw || '').trim();
  if (!msg) return 'Não foi possível abrir o Mercado Pago.';
  if (/both payer and collector must be real or test users/i.test(msg)) {
    return 'Não foi possível abrir o pagamento neste ambiente de testes do Mercado Pago. Tente de novo em instantes ou fale com o suporte PetMi.';
  }
  if (/\[mp_client_4xx\]/i.test(msg)) {
    return 'O Mercado Pago rejeitou esta autorização. Revise os dados e tente novamente.';
  }
  return msg;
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
    throw new MercadoPagoApiError(detail, res.status);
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

/** A API GET /authorized_payments/search rejeita limit > 12. */
export function clampMercadoPagoAuthorizedPaymentsLimit(limit?: number): number {
  return Math.min(Math.max(Number(limit ?? 12) || 12, 1), 12);
}

/** Busca faturas/cobranças autorizadas de uma assinatura (GET /authorized_payments/search). */
export async function searchMercadoPagoAuthorizedPayments(input: {
  preapprovalId: string;
  limit?: number;
}): Promise<MercadoPagoAuthorizedPayment[]> {
  const token = mercadoPagoAccessToken();
  if (!token) throw new Error('MERCADOPAGO_ACCESS_TOKEN não configurado');
  const params = new URLSearchParams({
    preapproval_id: input.preapprovalId,
    limit: String(clampMercadoPagoAuthorizedPaymentsLimit(input.limit)),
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
