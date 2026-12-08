/**
 * URL pública de pagamento (InfinitePay) a partir de um intent Recebe.
 * Só devolve URL se houver checkout_url e valid_until ainda no futuro.
 */
export function resolvePublicCheckoutUrl(
  intent: { checkout_url?: string | null; valid_until?: string | null } | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!intent?.checkout_url || !intent.valid_until) return null;
  if (new Date(String(intent.valid_until)).getTime() <= nowMs) return null;
  return String(intent.checkout_url);
}
