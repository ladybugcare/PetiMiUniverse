import type { PocConfig } from './config.ts';
import {
  assertNoBillingCredentials,
  assertTestAccountIdentity,
  assertTestTokenResponse,
  assertWebhookUrl,
  BloqueioLaboratorio,
  findLiveMode,
} from './guards.ts';
import { callApi, type ApiResult } from './http.ts';
import { persistTokenResponse } from './oauth.ts';
import {
  assertCredentialNotBlocked,
  blockCredentialAfterProductionResponse,
  loadToken,
  type StoredOAuthToken,
} from './storage.ts';

export function isSecondAccount(alias: string): boolean {
  return alias === 'vendedor2' || alias === 'aplicacao2';
}

export function assertOAuthAlias(alias: string): void {
  if (alias !== 'vendedor' && alias !== 'aplicacao' && !isSecondAccount(alias)) {
    throw new BloqueioLaboratorio(
      `Conta "${alias}" desconhecida. Use vendedor para a autorização principal ou vendedor2 para a segunda autorização de teste.`,
    );
  }
}

export function assertLaboratoryReadyForApi(config: PocConfig): void {
  assertNoBillingCredentials(config);
  if (!config.environmentDeclaredTest) {
    throw new BloqueioLaboratorio(
      'Ambiente de teste não confirmado. Defina HUB_RECEBE_MP_POC_AMBIENTE=teste somente para o laboratório com contas de teste.',
    );
  }
  if (config.applicationId && config.clientId && config.applicationId !== config.clientId) {
    throw new BloqueioLaboratorio(
      'HUB_RECEBE_MP_POC_CLIENT_ID difere de HUB_RECEBE_MP_POC_APPLICATION_ID. Use o número da aplicação PetMi Recebe nos dois campos.',
    );
  }
  assertWebhookUrl(config.webhookUrl);
}

export function loadOAuthTestToken(alias: string): StoredOAuthToken {
  assertOAuthAlias(alias);
  const token = loadToken(alias);
  if (!token?.access_token) {
    throw new BloqueioLaboratorio(
      `Não há token OAuth de teste salvo para "${alias}". Conclua a autorização OAuth com a conta de teste vendedora antes de consultar ou criar cobranças.`,
    );
  }
  if (token.live_mode !== false || token.test_account_verified !== true || !token.verified_account_id) {
    throw new BloqueioLaboratorio(
      `O token OAuth salvo para "${alias}" não tem confirmação de teste e de conta de teste. Ele não será usado. Refaça a autorização OAuth.`,
    );
  }
  assertCredentialNotBlocked(token.access_token);
  return token;
}

function identityOptions(config: PocConfig, alias: string, tokenUserId?: string | number) {
  const second = isSecondAccount(alias);
  if (!second && !config.sellerUserId) {
    throw new BloqueioLaboratorio(
      'Informe HUB_RECEBE_MP_POC_SELLER_USER_ID com o User ID da conta de teste vendedora. A conta não pode ser validada sem esse identificador, e nenhuma operação financeira será enviada.',
    );
  }
  return {
    label: `o token OAuth de "${alias}"`,
    expectedUserId: second ? undefined : config.sellerUserId,
    forbiddenUserId: second ? config.sellerUserId || undefined : undefined,
    tokenUserId,
  };
}

/**
 * Consulta somente leitura de GET /users/me e exige conta de teste
 * antes de liberar o token para qualquer outra chamada.
 */
export async function verifyTestAccountBeforeUse(
  config: PocConfig,
  alias: string,
  accessToken: string,
  tokenUserId?: string | number,
): Promise<{ accountId: string; result: ApiResult }> {
  assertLaboratoryReadyForApi(config);
  assertCredentialNotBlocked(accessToken);
  const result = await callApi({
    method: 'GET',
    path: '/users/me',
    token: accessToken,
    evidenceName: `preflight-identidade-${alias}`,
  });
  if (findLiveMode(result.body) === true) {
    blockCredentialAfterProductionResponse(accessToken);
  }
  if (!result.ok) {
    throw new BloqueioLaboratorio(
      `A consulta prévia GET /users/me falhou (HTTP ${result.status}). O token não foi liberado e nenhuma operação financeira foi enviada.`,
    );
  }
  try {
    const accountId = assertTestAccountIdentity(
      result.body,
      identityOptions(config, alias, tokenUserId),
    );
    return { accountId, result };
  } catch (error) {
    if (error instanceof BloqueioLaboratorio && /não foi identificada como conta de teste|live_mode=true/.test(error.message)) {
      blockCredentialAfterProductionResponse(accessToken);
    }
    throw error;
  }
}

/**
 * Recebe a resposta da troca ou renovação OAuth, confere live_mode=false
 * e a conta de teste, e só então grava o token.
 */
export async function acceptOAuthTokenResponse(
  config: PocConfig,
  alias: string,
  result: ApiResult,
): Promise<StoredOAuthToken> {
  assertOAuthAlias(alias);
  if (!result.ok || !result.body || typeof result.body !== 'object') {
    throw new BloqueioLaboratorio(`A resposta OAuth foi recusada (HTTP ${result.status}). Nenhum token foi salvo.`);
  }
  const body = result.body as Record<string, unknown>;
  const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
  if (body.live_mode === true && accessToken) {
    blockCredentialAfterProductionResponse(accessToken);
  }
  assertTestTokenResponse(body);
  const tokenUserId =
    typeof body.user_id === 'number' || typeof body.user_id === 'string' ? body.user_id : undefined;
  const { accountId } = await verifyTestAccountBeforeUse(config, alias, accessToken, tokenUserId);
  return persistTokenResponse(alias, body, accountId);
}

export async function verifiedOAuthTokenForCall(
  config: PocConfig,
  alias: string,
): Promise<{ token: string; accountId: string }> {
  const stored = loadOAuthTestToken(alias);
  const { accountId } = await verifyTestAccountBeforeUse(
    config,
    alias,
    stored.access_token,
    stored.user_id,
  );
  if (stored.verified_account_id !== accountId) {
    throw new BloqueioLaboratorio(
      `A conta atual ${accountId} difere da conta ${stored.verified_account_id} confirmada quando o token foi salvo. Nenhuma operação foi enviada.`,
    );
  }
  return { token: stored.access_token, accountId };
}
