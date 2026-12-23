/**
 * Kill switch do Mercado Pago no PetMi Recebe.
 * Independente de HUB_RECEBE_ENABLED e de HUB_RECEBE_TAP_ENABLED.
 * HUB_RECEBE_MERCADOPAGO_ENABLED deve ser exatamente 'true'.
 * Ausente ou qualquer outro valor mantém o provedor desligado.
 *
 * A5: a flag de cobrança sozinha não libera Order real. A confirmação
 * financeira e a conciliação ainda não existem (A6). Testes locais podem
 * liberar o pipeline só com o mecanismo isolado abaixo.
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

/**
 * O bypass de testes só vale dentro do Jest. NODE_ENV=test sozinho não libera
 * cobrança em staging ou produção.
 */
function isJestRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.JEST_WORKER_ID);
}

/**
 * Pipeline financeiro Mercado Pago (confirmação + conciliação).
 * Permanece falso até a A6. Em Jest, só o env de teste isolado libera mocks.
 */
export function isRecebeMercadoPagoFinancialPipelineReady(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isJestRuntime(env)) return false;
  return String(env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE || '').trim() === 'true';
}

export function isRecebeMercadoPagoCheckoutEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isRecebeMercadoPagoFeatureEnabled(env) && isRecebeMercadoPagoFinancialPipelineReady(env);
}

export function assertRecebeMercadoPagoChargeEnabled(): void {
  if (!isRecebeMercadoPagoFeatureEnabled()) {
    throw Object.assign(new Error('Mercado Pago não está habilitado neste ambiente'), {
      status: 403,
      code: 'RECEBE_MERCADOPAGO_DISABLED',
    });
  }
  if (!isRecebeMercadoPagoFinancialPipelineReady()) {
    throw Object.assign(
      new Error(
        'A cobrança Mercado Pago permanece bloqueada até a confirmação e a conciliação financeira estarem disponíveis.',
      ),
      { status: 409, code: 'RECEBE_MERCADOPAGO_FINANCIAL_PIPELINE_UNAVAILABLE' },
    );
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
