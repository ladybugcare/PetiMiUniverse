/**
 * Credenciais da aplicação PetMi Recebe no Mercado Pago.
 * Nunca lê MERCADOPAGO_ACCESS_TOKEN, MERCADOPAGO_WEBHOOK_SECRET nem client secret do billing.
 */

export type RecebeMercadoPagoEnvironment = 'test' | 'prod';

export type RecebeMercadoPagoAppConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  environment: RecebeMercadoPagoEnvironment;
  webhookSecret: string | null;
};

const BILLING_ENV_KEYS = [
  'MERCADOPAGO_ACCESS_TOKEN',
  'MERCADOPAGO_WEBHOOK_SECRET',
  'MERCADOPAGO_CLIENT_SECRET',
  'MERCADOPAGO_CLIENT_ID',
] as const;

export function listBillingMercadoPagoEnvKeys(): readonly string[] {
  return BILLING_ENV_KEYS;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = String(env[key] || '').trim();
  if (!value) {
    throw Object.assign(new Error(`${key} ausente. O Recebe não usa credenciais do billing SaaS.`), {
      status: 503,
      code: 'RECEBE_MP_APP_CONFIG_MISSING',
    });
  }
  return value;
}

export function readRecebeMercadoPagoAppConfig(
  env: NodeJS.ProcessEnv = process.env,
): RecebeMercadoPagoAppConfig {
  const environmentRaw = String(env.HUB_RECEBE_MP_ENVIRONMENT || '').trim().toLowerCase();
  if (environmentRaw !== 'test' && environmentRaw !== 'prod') {
    throw Object.assign(new Error('HUB_RECEBE_MP_ENVIRONMENT deve ser test ou prod'), {
      status: 503,
      code: 'RECEBE_MP_APP_CONFIG_MISSING',
    });
  }
  const webhookSecret = String(env.HUB_RECEBE_MP_WEBHOOK_SECRET || '').trim() || null;
  return {
    clientId: required(env, 'HUB_RECEBE_MP_CLIENT_ID'),
    clientSecret: required(env, 'HUB_RECEBE_MP_CLIENT_SECRET'),
    redirectUri: required(env, 'HUB_RECEBE_MP_REDIRECT_URI'),
    environment: environmentRaw,
    webhookSecret,
  };
}

export function assertNoBillingCredentialFallback(env: NodeJS.ProcessEnv = process.env): void {
  const recebeReady =
    Boolean(String(env.HUB_RECEBE_MP_CLIENT_ID || '').trim()) &&
    Boolean(String(env.HUB_RECEBE_MP_CLIENT_SECRET || '').trim());
  if (recebeReady) return;
  const billingPresent = BILLING_ENV_KEYS.some((key) => Boolean(String(env[key] || '').trim()));
  if (billingPresent) {
    throw Object.assign(
      new Error('Credenciais do billing SaaS não podem ser usadas no PetMi Recebe'),
      { status: 503, code: 'RECEBE_MP_BILLING_FALLBACK_FORBIDDEN' },
    );
  }
}
