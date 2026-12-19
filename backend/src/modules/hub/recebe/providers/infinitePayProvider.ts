import { buildInfiniteTapDeeplink } from '../recebeTapLogic.js';
import type {
  CreateCheckoutLinkInput,
  CreateCheckoutLinkResult,
  PaymentCheckInput,
  PaymentCheckResult,
  TutorPaymentProvider,
} from './types.js';

const LINKS_URL = 'https://api.checkout.infinitepay.io/links';
const CHECK_URL = 'https://api.checkout.infinitepay.io/payment_check';

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export class InfinitePayProvider implements TutorPaymentProvider {
  readonly id = 'infinitepay' as const;
  readonly capabilities = ['checkout_link', 'infinite_tap'] as const;

  buildInfiniteTapDeeplink(input: {
    amountCents: number;
    paymentMethod: 'credit' | 'debit';
    installments: number;
    orderId: string;
    resultUrl: string;
    handle?: string | null;
    docNumber?: string | null;
  }): string {
    return buildInfiniteTapDeeplink(input);
  }

  async createCheckoutLink(input: CreateCheckoutLinkInput): Promise<CreateCheckoutLinkResult> {
    const requestPayload: Record<string, unknown> = {
      handle: input.handle.replace(/^\$/, ''),
      order_nsu: input.orderNsu,
      webhook_url: input.webhookUrl,
      customer: input.customer,
      items: input.items.map((it) => ({
        quantity: it.quantity,
        price: it.priceCents,
        description: it.description,
      })),
      options: {
        single_payment: true,
        valid_until: input.validUntilIso,
      },
    };
    if (input.redirectUrl) {
      requestPayload.redirect_url = input.redirectUrl;
    }

    const res = await fetch(LINKS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': input.apiKey,
      },
      body: JSON.stringify(requestPayload),
    });

    const raw = asRecord(await res.json().catch(() => ({})));
    if (!res.ok) {
      const msg =
        String(raw.message || raw.error || raw.detail || `InfinitePay /links HTTP ${res.status}`);
      const err = new Error(msg) as Error & { status?: number; raw?: unknown };
      err.status = res.status;
      err.raw = raw;
      throw err;
    }

    const checkoutUrl = String(
      raw.url || raw.checkout_url || raw.link || raw.payment_link || '',
    ).trim();
    if (!checkoutUrl) {
      throw new Error('InfinitePay /links não retornou URL de checkout');
    }

    return {
      checkoutUrl,
      slug: raw.slug != null ? String(raw.slug) : null,
      raw,
      requestPayload,
    };
  }

  async createCheckoutLinkFromExactPayload(opts: {
    apiKey: string;
    requestPayload: Record<string, unknown>;
  }): Promise<CreateCheckoutLinkResult> {
    const requestPayload = { ...opts.requestPayload };
    const res = await fetch(LINKS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': opts.apiKey,
      },
      body: JSON.stringify(requestPayload),
    });
    const raw = asRecord(await res.json().catch(() => ({})));
    if (!res.ok) {
      const msg =
        String(raw.message || raw.error || raw.detail || `InfinitePay /links HTTP ${res.status}`);
      const err = new Error(msg) as Error & { status?: number; raw?: unknown };
      err.status = res.status;
      err.raw = raw;
      throw err;
    }
    const checkoutUrl = String(
      raw.url || raw.checkout_url || raw.link || raw.payment_link || '',
    ).trim();
    if (!checkoutUrl) {
      throw new Error('InfinitePay /links não retornou URL de checkout');
    }
    return {
      checkoutUrl,
      slug: raw.slug != null ? String(raw.slug) : null,
      raw,
      requestPayload,
    };
  }

  async paymentCheck(input: PaymentCheckInput): Promise<PaymentCheckResult> {
    const body = {
      handle: input.handle.replace(/^\$/, ''),
      order_nsu: input.orderNsu,
      transaction_nsu: input.transactionNsu,
      slug: input.slug,
    };
    const res = await fetch(CHECK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': input.apiKey,
      },
      body: JSON.stringify(body),
    });
    const raw = asRecord(await res.json().catch(() => ({})));
    if (!res.ok) {
      const msg = String(raw.message || raw.error || `InfinitePay /payment_check HTTP ${res.status}`);
      const err = new Error(msg) as Error & { status?: number; raw?: unknown };
      err.status = res.status;
      err.raw = raw;
      throw err;
    }

    const success = raw.success === true;
    const paid = raw.paid === true;
    const amount = raw.amount != null ? Number(raw.amount) : null;
    const paidAmount = raw.paid_amount != null ? Number(raw.paid_amount) : null;
    const installments = raw.installments != null ? Number(raw.installments) : null;
    const cm = String(raw.capture_method || '').toLowerCase();
    const captureMethod =
      cm === 'pix' ? 'pix' : cm === 'credit_card' ? 'credit_card' : null;

    return {
      success,
      paid,
      amountCents: Number.isFinite(amount) ? amount : null,
      paidAmountCents: Number.isFinite(paidAmount) ? paidAmount : null,
      installments: Number.isFinite(installments) ? installments : null,
      captureMethod,
      raw,
    };
  }
}

export function getTutorPaymentProvider(id: 'infinitepay' = 'infinitepay'): TutorPaymentProvider {
  if (id === 'infinitepay') return new InfinitePayProvider();
  throw new Error(`Provedor não suportado: ${id}`);
}
