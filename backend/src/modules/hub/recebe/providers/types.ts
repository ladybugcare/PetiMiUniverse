export type TutorPaymentProviderId = 'infinitepay';

export type TutorPaymentCapability = 'checkout_link' | 'infinite_tap';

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
