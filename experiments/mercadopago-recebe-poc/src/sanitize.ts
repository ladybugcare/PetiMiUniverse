const SENSITIVE_KEYS =
  /^(access_token|refresh_token|client_secret|code|code_verifier|authorization|public_key|token|secret|password|x-signature)$/i;

const TOKEN_PATTERN = /\b(?:APP_USR|TEST)-[A-Za-z0-9-]{8,}\b/g;
const REFRESH_PATTERN = /\bTG-[A-Za-z0-9-]{8,}\b/g;

export function maskValue(value: string): string {
  if (value.length <= 8) return '***';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function sanitize(value: unknown, key = ''): unknown {
  if (typeof value === 'string') {
    if (SENSITIVE_KEYS.test(key)) return maskValue(value);
    return value.replace(TOKEN_PATTERN, '[token removido]').replace(REFRESH_PATTERN, '[token removido]');
  }
  if (Array.isArray(value)) return value.map((item) => sanitize(item));
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      output[childKey] = SENSITIVE_KEYS.test(childKey)
        ? typeof childValue === 'string'
          ? maskValue(childValue)
          : '***'
        : sanitize(childValue, childKey);
    }
    return output;
  }
  return value;
}

export function sanitizeText(text: string): string {
  return text.replace(TOKEN_PATTERN, '[token removido]').replace(REFRESH_PATTERN, '[token removido]');
}
