/**
 * URL pública de pagamento a partir de um intent Recebe.
 * Só devolve URL se houver checkout_url e valid_until ainda no futuro.
 */
export function resolvePublicCheckoutUrl(
  intent:
    | {
        checkout_url?: string | null;
        valid_until?: string | null;
        provider?: string | null;
        status?: string | null;
      }
    | null
    | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!intent?.checkout_url) return null;
  // Expiração local não prova que a Order do Mercado Pago deixou de ser pagável.
  if (intent.provider === 'mercadopago') {
    if (intent.status && intent.status !== 'open') return null;
    return String(intent.checkout_url);
  }
  if (!intent.valid_until) return null;
  if (new Date(String(intent.valid_until)).getTime() <= nowMs) return null;
  return String(intent.checkout_url);
}
