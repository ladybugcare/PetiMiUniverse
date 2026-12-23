/**
 * Autorização de conexão OAuth do Mercado Pago no PetMi Recebe.
 * Independente de HUB_RECEBE_MERCADOPAGO_ENABLED, que continua sendo a flag de cobrança.
 * HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED deve ser exatamente 'true'.
 */

export type RecebeMercadoPagoOAuthFeatureAccess = {
  enabled: boolean;
  denyReason: 'FLAG_DISABLED' | 'FLAG_INVALID' | null;
};

export function evaluateRecebeMercadoPagoOAuthFeatureFlag(
  env: NodeJS.ProcessEnv = process.env,
): RecebeMercadoPagoOAuthFeatureAccess {
  const raw = env.HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED;
  if (raw == null || String(raw).trim() === '') {
    return { enabled: false, denyReason: 'FLAG_DISABLED' };
  }
  if (String(raw).trim() !== 'true') {
    return { enabled: false, denyReason: 'FLAG_INVALID' };
  }
  return { enabled: true, denyReason: null };
}

export function isRecebeMercadoPagoOAuthFeatureEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return evaluateRecebeMercadoPagoOAuthFeatureFlag(env).enabled;
}

export function assertRecebeMercadoPagoOAuthEnabled(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isRecebeMercadoPagoOAuthFeatureEnabled(env)) {
    throw Object.assign(new Error('Conexão OAuth do Mercado Pago não está habilitada neste ambiente'), {
      status: 403,
      code: 'RECEBE_MERCADOPAGO_OAUTH_DISABLED',
    });
  }
}
