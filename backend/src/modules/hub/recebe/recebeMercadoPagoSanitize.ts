const SENSITIVE_KEY =
  /(access_token|refresh_token|client_secret|code_verifier|authorization|webhook_secret|api_key)/i;

const TOKENISH =
  /\b(?:APP_USR-|TEST-|TG-)[A-Za-z0-9._-]{8,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;

export function sanitizeRecebeMercadoPagoText(value: unknown): string {
  const text = String(value ?? '');
  return text.replace(TOKENISH, '[redacted]').replace(SENSITIVE_KEY, '[redacted_field]');
}

export function sanitizeRecebeMercadoPagoValue(value: unknown): unknown {
  if (value == null) return value;
  if (typeof value === 'string') return sanitizeRecebeMercadoPagoText(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeRecebeMercadoPagoValue(item));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : sanitizeRecebeMercadoPagoValue(nested);
    }
    return out;
  }
  return value;
}

export function assertNoRecebeMercadoPagoSecretLeak(payload: unknown, secrets: string[]): void {
  const serialized = JSON.stringify(payload ?? {});
  for (const secret of secrets) {
    if (secret && serialized.includes(secret)) {
      throw new Error('Resposta ou log do Recebe Mercado Pago contém credencial');
    }
  }
}
