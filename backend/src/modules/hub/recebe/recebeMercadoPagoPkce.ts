import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const RECEBE_MP_OAUTH_SCOPES = ['offline_access', 'read', 'write'] as const;
export const RECEBE_MP_STATE_TTL_MS = 10 * 60 * 1000;
export const RECEBE_MP_RENEW_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;

export function createRecebeMercadoPagoPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function createRecebeMercadoPagoState(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRecebeMercadoPagoState(state: string): string {
  return createHash('sha256').update(state, 'utf8').digest('hex');
}

export function pkceChallengeFromVerifier(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function safeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function parseScopeList(scope: string | string[] | null | undefined): string[] {
  if (Array.isArray(scope)) {
    return scope.map((item) => String(item).trim()).filter(Boolean);
  }
  return String(scope || '')
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function hasRequiredRecebeMercadoPagoScopes(scope: string | string[] | null | undefined): boolean {
  const granted = new Set(parseScopeList(scope));
  return RECEBE_MP_OAUTH_SCOPES.every((required) => granted.has(required));
}

export function buildRecebeMercadoPagoAuthorizationUrl(opts: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  const url = new URL('https://auth.mercadopago.com.br/authorization');
  url.searchParams.set('client_id', opts.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('platform_id', 'mp');
  url.searchParams.set('redirect_uri', opts.redirectUri);
  url.searchParams.set('state', opts.state);
  url.searchParams.set('scope', RECEBE_MP_OAUTH_SCOPES.join(' '));
  url.searchParams.set('code_challenge', opts.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}
