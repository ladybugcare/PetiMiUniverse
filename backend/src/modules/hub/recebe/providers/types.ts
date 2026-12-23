export type TutorPaymentProviderId = 'infinitepay' | 'mercadopago';

export type TutorPaymentCapability = 'checkout_link' | 'infinite_tap';

export type RecebeLedgerPaymentMethod = 'pix' | 'credit_card' | 'debit_card' | 'payment_link';

export function isTutorPaymentProviderId(value: unknown): value is TutorPaymentProviderId {
  return value === 'infinitepay' || value === 'mercadopago';
}

export function ledgerNoteForProvider(provider: string | null | undefined): string {
  if (provider === 'mercadopago') return 'Petmi Recebe / Mercado Pago';
  return 'Petmi Recebe / InfinitePay';
}

/** Contrato InfinitePay de criação de link. Permanece específico deste adapter. */
export type CreateCheckoutLinkInput = {
  orderNsu: string;
  amountCents: number;
  description: string;
  items: Array<{ quantity: number; priceCents: number; description: string }>;
  customer?: { name?: string; email?: string; phone_number?: string };
  /** Se omitido, a InfinitePay exibe o comprovante (sem voltar ao Hub). */
  redirectUrl?: string;
  webhookUrl: string;
  validUntilIso: string;
  singlePayment: true;
  handle: string;
  apiKey: string;
};

export type CreateCheckoutLinkResult = {
  checkoutUrl: string;
  slug?: string | null;
  raw: Record<string, unknown>;
  /** Payload exact sent to provider (for creation_unknown recovery). */
  requestPayload: Record<string, unknown>;
};

export type PaymentCheckInput = {
  handle: string;
  apiKey: string;
  orderNsu: string;
  transactionNsu: string;
  slug: string;
};

export type PaymentCheckResult = {
  success: boolean;
  paid: boolean;
  amountCents: number | null;
  paidAmountCents: number | null;
  installments: number | null;
  captureMethod: 'pix' | 'credit_card' | null;
  raw: Record<string, unknown>;
};

export interface TutorPaymentProvider {
  readonly id: TutorPaymentProviderId;
  readonly capabilities: readonly TutorPaymentCapability[];
}

export interface MercadoPagoCheckoutAdapter extends TutorPaymentProvider {
  readonly id: 'mercadopago';
  createOrder(input: import('./mercadoPagoOrdersProvider.js').MercadoPagoCreateOrderInput): Promise<
    import('./mercadoPagoOrdersProvider.js').MercadoPagoOrderResult
  >;
  getOrder(input: {
    accessToken: string;
    orderId: string;
    amountCents?: number;
    externalReference?: string;
    expectedUserId?: string | null;
  }): Promise<import('./mercadoPagoOrdersProvider.js').MercadoPagoOrderResult>;
}

export interface InfinitePayCheckoutAdapter extends TutorPaymentProvider {
  readonly id: 'infinitepay';
  createCheckoutLink(input: CreateCheckoutLinkInput): Promise<CreateCheckoutLinkResult>;
  /** Reenvia payload canônico exact (recovery creation_unknown). */
  createCheckoutLinkFromExactPayload(opts: {
    apiKey: string;
    requestPayload: Record<string, unknown>;
  }): Promise<CreateCheckoutLinkResult>;
  paymentCheck(input: PaymentCheckInput): Promise<PaymentCheckResult>;
  buildInfiniteTapDeeplink?(input: {
    amountCents: number;
    paymentMethod: 'credit' | 'debit';
    installments: number;
    orderId: string;
    resultUrl: string;
    handle?: string | null;
    docNumber?: string | null;
  }): string;
}
