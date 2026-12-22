import crypto from 'node:crypto';
import type { PocConfig } from './config.ts';
import {
  assertPkceVerifier,
  assertRedirectUri,
  assertTestTokenResponse,
  BloqueioLaboratorio,
} from './guards.ts';
import {
  clearPending,
  loadPending,
  savePending,
  saveToken,
  type StoredOAuthToken,
} from './storage.ts';

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildAuthorizationUrl(
  config: PocConfig,
  alias: string,
  options: { pkce: boolean },
): string {
  if (!options.pkce) {
    throw new BloqueioLaboratorio(
      'O fluxo principal usa OAuth com PKCE S256. A geração da URL sem PKCE está bloqueada.',
    );
  }
  if (!config.clientId) {
    throw new BloqueioLaboratorio('HUB_RECEBE_MP_POC_CLIENT_ID não configurado.');
  }
  if (config.applicationId && config.applicationId !== config.clientId) {
    throw new BloqueioLaboratorio(
      'HUB_RECEBE_MP_POC_CLIENT_ID difere de HUB_RECEBE_MP_POC_APPLICATION_ID. Use o número da aplicação PetMi Recebe nos dois campos.',
    );
  }
  const redirectUri = assertRedirectUri(config.redirectUri);
  const state = crypto.randomBytes(24).toString('base64url');
  const pkce = createPkce();

  const url = new URL('https://auth.mercadopago.com.br/authorization');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('platform_id', 'mp');
  url.searchParams.set('state', state);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', 'offline_access read write');
  url.searchParams.set('code_challenge', pkce.challenge);
  url.searchParams.set('code_challenge_method', 'S256');

  savePending({
    alias,
    state,
    code_verifier: pkce.verifier,
    redirect_uri: redirectUri,
    created_at: new Date().toISOString(),
  });

  return url.toString();
}

export function validateCallback(params: URLSearchParams): {
  code: string;
  alias: string;
  verifier: string;
  redirectUri: string;
} {
  const pending = loadPending();
  if (!pending) {
    throw new BloqueioLaboratorio('Não há autorização OAuth pendente. Gere a URL novamente.');
  }
  const ageMs = Date.now() - Date.parse(pending.created_at);
  if (!Number.isFinite(ageMs) || ageMs > 10 * 60 * 1000) {
    clearPending();
    throw new BloqueioLaboratorio('A autorização pendente expirou. Gere a URL novamente.');
  }
  const state = params.get('state');
  if (!state || state !== pending.state) {
    throw new BloqueioLaboratorio('state inválido ou diferente da autorização iniciada.');
  }
  if (params.get('error')) {
    throw new BloqueioLaboratorio(`Autorização recusada: ${params.get('error')}`);
  }
  const code = params.get('code');
  if (!code) {
    throw new BloqueioLaboratorio('Callback sem parâmetro code.');
  }
  return {
    code,
    alias: pending.alias,
    verifier: assertPkceVerifier(pending.code_verifier),
    redirectUri: pending.redirect_uri,
  };
}

export function tokenRequestBody(
  config: PocConfig,
  grant:
    | {
        grant_type: 'authorization_code';
        code: string;
        redirect_uri: string;
        code_verifier?: string;
        omitVerifierForNegativeTest?: boolean;
      }
    | { grant_type: 'refresh_token'; refresh_token: string },
): Record<string, unknown> {
  if (!config.clientId || !config.clientSecret) {
    throw new BloqueioLaboratorio(
      'Configure HUB_RECEBE_MP_POC_CLIENT_ID e HUB_RECEBE_MP_POC_CLIENT_SECRET da aplicação nova.',
    );
  }
  const body: Record<string, unknown> = {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: grant.grant_type,
    test_token: true,
  };
  if (grant.grant_type === 'authorization_code') {
    body.code = grant.code;
    body.redirect_uri = assertRedirectUri(grant.redirect_uri);
    if (grant.code_verifier) body.code_verifier = grant.code_verifier;
    else if (!grant.omitVerifierForNegativeTest) {
      throw new BloqueioLaboratorio('A troca do código OAuth exige o code_verifier do PKCE.');
    }
  } else {
    body.refresh_token = grant.refresh_token;
  }
  return body;
}

export function persistTokenResponse(
  alias: string,
  body: unknown,
  verifiedAccountId: string,
): StoredOAuthToken {
  if (!body || typeof body !== 'object') {
    throw new BloqueioLaboratorio('Resposta OAuth inválida.');
  }
  if (!verifiedAccountId) {
    throw new BloqueioLaboratorio(
      'O token OAuth só pode ser salvo depois da confirmação prévia de que a conta é de teste.',
    );
  }
  const token = body as Record<string, unknown>;
  assertTestTokenResponse(token);
  const stored: StoredOAuthToken = {
    alias,
    access_token: token.access_token as string,
    refresh_token: typeof token.refresh_token === 'string' ? token.refresh_token : undefined,
    public_key: typeof token.public_key === 'string' ? token.public_key : undefined,
    live_mode: false,
    user_id:
      typeof token.user_id === 'number' || typeof token.user_id === 'string'
        ? token.user_id
        : undefined,
    scope: typeof token.scope === 'string' ? token.scope : undefined,
    expires_in: typeof token.expires_in === 'number' ? token.expires_in : undefined,
    obtained_at: new Date().toISOString(),
    test_account_verified: true,
    verified_account_id: verifiedAccountId,
  };
  saveToken(stored);
  clearPending();
  return stored;
}
