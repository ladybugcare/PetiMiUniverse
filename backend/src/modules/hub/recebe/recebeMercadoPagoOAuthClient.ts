import { sanitizeRecebeMercadoPagoText } from './recebeMercadoPagoSanitize.js';

export type MercadoPagoTokenResponse = {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  expires_in: number;
  scope?: string;
  user_id: number | string;
  live_mode?: boolean;
  public_key?: string;
};

export type MercadoPagoUserIdentity = {
  id: number | string;
  nickname?: string | null;
  site_id?: string | null;
  country_id?: string | null;
};

export type RecebeMercadoPagoOAuthClient = {
  exchangeAuthorizationCode(input: {
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
    codeVerifier: string;
    testToken: boolean;
  }): Promise<MercadoPagoTokenResponse>;
  refreshTokens(input: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
    testToken: boolean;
  }): Promise<MercadoPagoTokenResponse>;
  getCurrentUser(accessToken: string): Promise<MercadoPagoUserIdentity>;
};

function httpError(message: string, status: number, code: string): Error {
  return Object.assign(new Error(sanitizeRecebeMercadoPagoText(message)), { status, code });
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { error: sanitizeRecebeMercadoPagoText(text).slice(0, 180) };
  }
}

function asTokenResponse(body: Record<string, unknown>): MercadoPagoTokenResponse {
  const access = String(body.access_token || '');
  const refresh = String(body.refresh_token || '');
  if (!access || !refresh) {
    throw httpError('Resposta OAuth sem par de tokens', 502, 'RECEBE_MP_OAUTH_TOKEN_INVALID');
  }
  return {
    access_token: access,
    refresh_token: refresh,
    token_type: body.token_type ? String(body.token_type) : undefined,
    expires_in: Number(body.expires_in || 0),
    scope: body.scope ? String(body.scope) : undefined,
    user_id: (body.user_id as number | string) ?? '',
    live_mode: typeof body.live_mode === 'boolean' ? body.live_mode : undefined,
    public_key: body.public_key ? String(body.public_key) : undefined,
  };
}

/** Cliente HTTP real. Testes automatizados não devem instanciar esta fábrica. */
export function createHttpRecebeMercadoPagoOAuthClient(
  fetchImpl: typeof fetch = fetch,
): RecebeMercadoPagoOAuthClient {
  if (process.env.NODE_ENV === 'test') {
    throw new Error('Cliente HTTP do Mercado Pago bloqueado em teste');
  }

  return {
    async exchangeAuthorizationCode(input) {
      const res = await fetchImpl('https://api.mercadopago.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_id: input.clientId,
          client_secret: input.clientSecret,
          grant_type: 'authorization_code',
          code: input.code,
          redirect_uri: input.redirectUri,
          code_verifier: input.codeVerifier,
          test_token: input.testToken,
        }),
      });
      const body = await readJson(res);
      if (!res.ok) {
        throw httpError(
          String(body.message || body.error || 'Falha na troca OAuth'),
          res.status,
          'RECEBE_MP_OAUTH_EXCHANGE_FAILED',
        );
      }
      return asTokenResponse(body);
    },

    async refreshTokens(input) {
      const res = await fetchImpl('https://api.mercadopago.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_id: input.clientId,
          client_secret: input.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: input.refreshToken,
          test_token: input.testToken,
        }),
      });
      const body = await readJson(res);
      if (!res.ok) {
        const code =
          String(body.error || '') === 'invalid_grant'
            ? 'RECEBE_MP_REFRESH_INVALID'
            : 'RECEBE_MP_REFRESH_FAILED';
        throw httpError(String(body.message || body.error || 'Falha na renovação OAuth'), res.status, code);
      }
      return asTokenResponse(body);
    },

    async getCurrentUser(accessToken) {
      const res = await fetchImpl('https://api.mercadopago.com/users/me', {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      });
      const body = await readJson(res);
      if (!res.ok) {
        throw httpError('Falha ao validar a conta Mercado Pago autorizada', res.status, 'RECEBE_MP_IDENTITY_FAILED');
      }
      return {
        id: (body.id as number | string) ?? '',
        nickname: body.nickname ? String(body.nickname) : null,
        site_id: body.site_id ? String(body.site_id) : null,
        country_id: body.country_id ? String(body.country_id) : null,
      };
    },
  };
}
