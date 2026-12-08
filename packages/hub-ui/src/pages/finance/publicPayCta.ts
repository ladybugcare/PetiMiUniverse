/** CTA «Pagar agora» na página pública — só com saldo e checkout Recebe já gerado. */
export function shouldShowPublicPayCta(
  balanceDue: number,
  paymentCheckoutUrl: string | null | undefined,
): boolean {
  return Number(balanceDue) > 0.009 && Boolean(paymentCheckoutUrl?.trim());
}
