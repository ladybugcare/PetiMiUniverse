/**
 * Kill switch do Mercado Pago no PetMi Recebe.
 * Independente de HUB_RECEBE_ENABLED e de HUB_RECEBE_TAP_ENABLED.
 * HUB_RECEBE_MERCADOPAGO_ENABLED deve ser exatamente 'true'.
 * Ausente ou qualquer outro valor mantém o provedor desligado.
 */

export type RecebeMercadoPagoFeatureAccess = {
  enabled: boolean;
  denyReason: 'FLAG_DISABLED' | 'FLAG_INVALID' | null;
};

export function evaluateRecebeMercadoPagoFeatureFlag(
  env: NodeJS.ProcessEnv = process.env,
): RecebeMercadoPagoFeatureAccess {
  const raw = env.HUB_RECEBE_MERCADOPAGO_ENABLED;
  if (raw == null || String(raw).trim() === '') {
    return { enabled: false, denyReason: 'FLAG_DISABLED' };
  }
  if (String(raw).trim() !== 'true') {
    return { enabled: false, denyReason: 'FLAG_INVALID' };
  }
  return { enabled: true, denyReason: null };
}

export function isRecebeMercadoPagoFeatureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return evaluateRecebeMercadoPagoFeatureFlag(env).enabled;
}

export function assertRecebeMercadoPagoChargeEnabled(): void {
  if (!isRecebeMercadoPagoFeatureEnabled()) {
    throw Object.assign(new Error('Mercado Pago não está habilitado neste ambiente'), {
      status: 403,
      code: 'RECEBE_MERCADOPAGO_DISABLED',
    });
  }
}

/** Compatível com os pontos que ainda recusam Mercado Pago só pela flag. */
export function assertRecebeMercadoPagoUnavailable(): void {
  assertRecebeMercadoPagoChargeEnabled();
}

/**
 * A4 cria o link. Confirmação autoritativa, webhook de pagamento e conciliação
 * ficam para A6. A flag de cobrança não libera liquidação.
 */
export function assertRecebeMercadoPagoPaymentConfirmationUnavailable(): never {
  throw Object.assign(
    new Error('A confirmação de pagamento Mercado Pago ainda não está disponível'),
    { status: 409, code: 'RECEBE_MERCADOPAGO_PAYMENT_UNAVAILABLE' },
  );
}
