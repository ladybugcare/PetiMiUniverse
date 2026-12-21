import { createHash, randomBytes } from 'node:crypto';

export const TAP_INTENT_TTL_MS = 15 * 60 * 1000;
export const TAP_HANDOFF_TTL_MS = 10 * 60 * 1000;
export const TAP_APP_REFERRER = 'PetMiHub';

export type TapPaymentMethod = 'credit' | 'debit';
export type TapCaptureMethod = 'credit_card' | 'debit_card';

export function hashTapToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateTapToken(): string {
  return randomBytes(32).toString('base64url');
}

export function digitsOnly(value: string | null | undefined): string {
  return String(value || '').replace(/\D/g, '');
}

export function tapPaymentMethodToCapture(method: TapPaymentMethod): TapCaptureMethod {
  return method === 'debit' ? 'debit_card' : 'credit_card';
}

export function captureToTapPaymentMethod(method: string | null | undefined): TapPaymentMethod | null {
  const raw = String(method || '').toLowerCase();
  if (raw === 'debit' || raw === 'debit_card') return 'debit';
  if (raw === 'credit' || raw === 'credit_card') return 'credit';
  return null;
}

export function assertTapChargeParams(opts: {
  amountCents: number;
  paymentMethod: TapPaymentMethod;
  installments: number;
}): void {
  if (!Number.isFinite(opts.amountCents) || opts.amountCents < 100) {
    throw Object.assign(new Error('Valor mínimo InfinitePay é R$ 1,00'), { status: 400 });
  }
  if (opts.paymentMethod === 'debit' && opts.installments !== 1) {
    throw Object.assign(new Error('Débito InfiniteTap não parcela'), { status: 400 });
  }
  if (opts.paymentMethod === 'credit') {
    if (opts.installments < 1 || opts.installments > 12) {
      throw Object.assign(new Error('Crédito InfiniteTap aceita de 1 a 12 parcelas'), { status: 400 });
    }
    if (Math.floor(opts.amountCents / opts.installments) < 100) {
      throw Object.assign(new Error('Cada parcela InfiniteTap deve ser de pelo menos R$ 1,00'), {
        status: 400,
      });
    }
  }
}

export function hubWebBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.HUB_WEB_URL || '').replace(/\/$/, '');
}

export function buildTapHandoffUrl(token: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = hubWebBaseUrl(env);
  if (!base) {
    throw Object.assign(new Error('HUB_WEB_URL é obrigatória para o QR InfiniteTap'), { status: 503 });
  }
  return `${base}/hub/recebe/tap/${encodeURIComponent(token)}`;
}

export function buildTapReturnUrl(
  handoffId: string,
  env: NodeJS.ProcessEnv = process.env,
  returnCredential?: string | null,
): string {
  const base = hubWebBaseUrl(env);
  if (!base) {
    throw Object.assign(new Error('HUB_WEB_URL é obrigatória para o retorno InfiniteTap'), {
      status: 503,
    });
  }
  const url = `${base}/hub/recebe/tap/retorno?handoff=${encodeURIComponent(handoffId)}`;
  return returnCredential ? `${url}&rt=${encodeURIComponent(returnCredential)}` : url;
}

export function buildInfiniteTapDeeplink(opts: {
  amountCents: number;
  paymentMethod: TapPaymentMethod;
  installments: number;
  orderId: string;
  resultUrl: string;
  handle?: string | null;
  docNumber?: string | null;
}): string {
  const params = new URLSearchParams();
  params.set('amount', String(Math.round(opts.amountCents)));
  params.set('payment_method', opts.paymentMethod);
  params.set('installments', String(opts.paymentMethod === 'debit' ? 1 : opts.installments));
  params.set('order_id', opts.orderId);
  params.set('result_url', opts.resultUrl);
  params.set('app_client_referrer', TAP_APP_REFERRER);
  params.set('af_force_deeplink', 'true');
  const handle = String(opts.handle || '').replace(/^\$/, '').trim();
  if (handle) params.set('handle', handle);
  const doc = digitsOnly(opts.docNumber);
  if (doc) params.set('doc_number', doc);
  return `infinitepaydash://infinitetap-app?${params.toString()}`;
}

const RETURN_KEYS = [
  'order_id',
  'nsu',
  'aut',
  'card_brand',
  'handle',
  'merchant_document',
  'warning',
  'amount',
  'payment_method',
  'installments',
] as const;

export function sanitizeTapReturnPayload(input: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of RETURN_KEYS) {
    const raw = input[key];
    if (raw == null) continue;
    const value = String(raw).trim().slice(0, 120);
    if (value) out[key] = value;
  }
  return out;
}

export function tapConfirmDiverges(opts: {
  intentAmountCents: number;
  confirmAmountCents?: number | null;
  expectedCapture: TapCaptureMethod;
  confirmCapture?: string | null;
  expectedInstallments: number;
  confirmInstallments?: number | null;
  expectedHandle?: string | null;
  returnHandle?: string | null;
  expectedDoc?: string | null;
  returnDoc?: string | null;
}): string | null {
  if (
    opts.confirmAmountCents != null &&
    Number.isFinite(opts.confirmAmountCents) &&
    Math.abs(opts.confirmAmountCents - opts.intentAmountCents) > 1
  ) {
    return 'amount_mismatch';
  }
  if (opts.confirmCapture) {
    const got = captureToTapPaymentMethod(opts.confirmCapture);
    const expected = captureToTapPaymentMethod(opts.expectedCapture);
    if (got && expected && got !== expected) return 'method_mismatch';
  }
  if (
    opts.confirmInstallments != null &&
    Number.isFinite(opts.confirmInstallments) &&
    opts.confirmInstallments !== opts.expectedInstallments
  ) {
    return 'installments_mismatch';
  }
  const expectedHandle = String(opts.expectedHandle || '')
    .replace(/^\$/, '')
    .trim()
    .toLowerCase();
  const returnHandle = String(opts.returnHandle || '')
    .replace(/^\$/, '')
    .trim()
    .toLowerCase();
  if (expectedHandle && returnHandle && expectedHandle !== returnHandle) {
    return 'handle_mismatch';
  }
  const expectedDoc = digitsOnly(opts.expectedDoc);
  const returnDoc = digitsOnly(opts.returnDoc);
  if (expectedDoc && returnDoc && expectedDoc !== returnDoc) {
    return 'document_mismatch';
  }
  return null;
}

export function mapAllocatePaymentMethod(
  captureMethod?: string | null,
  opts?: { requireKnown?: boolean },
): 'pix' | 'credit_card' | 'debit_card' | null {
  if (captureMethod === 'credit_card') return 'credit_card';
  if (captureMethod === 'debit_card') return 'debit_card';
  if (captureMethod === 'pix') return 'pix';
  if (opts?.requireKnown) return null;
  return 'pix';
}
