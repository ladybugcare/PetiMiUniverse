import { BILLING_VARIABLES, type PocConfig } from './config.ts';

export class BloqueioLaboratorio extends Error {
  constructor(motivo: string) {
    super(`[BLOQUEIO DO LABORATÓRIO] ${motivo}`);
    this.name = 'BloqueioLaboratorio';
  }
}

export const API_HOST = 'api.mercadopago.com';
export const AUTH_HOSTS = new Set(['auth.mercadopago.com.br', 'auth.mercadopago.com']);
export const VALOR_MAXIMO_TESTE = 20;
export const VALOR_PADRAO_TESTE = 5;

const ALLOWED_API_PATHS: RegExp[] = [
  /^\/oauth\/token$/,
  /^\/users\/me$/,
  /^\/checkout\/preferences$/,
  /^\/checkout\/preferences\/[A-Za-z0-9_-]+$/,
  /^\/v1\/orders$/,
  /^\/v1\/orders\/[A-Za-z0-9_-]+$/,
  /^\/v1\/orders\/[A-Za-z0-9_-]+\/cancel$/,
  /^\/v1\/orders\/[A-Za-z0-9_-]+\/refund$/,
  /^\/v1\/payments\/search$/,
  /^\/v1\/payments\/[0-9]+$/,
  /^\/v1\/payments\/[0-9]+\/refunds$/,
  /^\/merchant_orders\/[0-9]+$/,
  /^\/merchant_orders\/search$/,
];

export function assertAllowedUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BloqueioLaboratorio(`URL inválida: ${rawUrl}`);
  }
  if (url.protocol !== 'https:') {
    throw new BloqueioLaboratorio(`Somente HTTPS é permitido: ${url.protocol}`);
  }
  if (url.hostname !== API_HOST) {
    throw new BloqueioLaboratorio(`Host fora da API do Mercado Pago: ${url.hostname}`);
  }
  if (!ALLOWED_API_PATHS.some((pattern) => pattern.test(url.pathname))) {
    throw new BloqueioLaboratorio(`Caminho fora da lista do laboratório: ${url.pathname}`);
  }
  if (/preapproval|authorized_payments|subscriptions/i.test(url.pathname)) {
    throw new BloqueioLaboratorio('Endpoints de assinatura do billing SaaS são proibidos no laboratório.');
  }
  return url;
}

export function assertNoBillingCredentials(config: PocConfig): void {
  if (config.billingVariablesPresentInEnvFile.length > 0) {
    throw new BloqueioLaboratorio(
      `O .env do laboratório contém variáveis do billing SaaS: ${config.billingVariablesPresentInEnvFile.join(', ')}. Remova-as. Use somente variáveis ${'HUB_RECEBE_MP_POC_*'} da aplicação nova.`,
    );
  }
}

export function assertTestExecutionAllowed(config: PocConfig, executeFlag: boolean): void {
  assertNoBillingCredentials(config);
  if (executeFlag && !config.environmentDeclaredTest) {
    throw new BloqueioLaboratorio(
      'Ambiente de teste não confirmado. Defina HUB_RECEBE_MP_POC_AMBIENTE=teste somente depois de copiar as credenciais da aba Teste da aplicação.',
    );
  }
  if (!executeFlag) {
    throw new BloqueioLaboratorio(
      'Chamada não enviada. Acrescente --executar para enviar a requisição de teste.',
    );
  }
  if (!config.testExecutionAuthorized) {
    throw new BloqueioLaboratorio(
      'Execução de teste não liberada. Defina HUB_RECEBE_MP_POC_EXECUCAO_TESTE=autorizada no .env do laboratório somente para contas de teste.',
    );
  }
}

export function assertTestTokenResponse(token: {
  live_mode?: unknown;
  access_token?: unknown;
}): void {
  if (token.live_mode !== false) {
    throw new BloqueioLaboratorio(
      'O token OAuth não está marcado como token de teste (live_mode diferente de false). Token descartado antes de qualquer uso.',
    );
  }
  if (typeof token.access_token !== 'string' || token.access_token.length === 0) {
    throw new BloqueioLaboratorio('Resposta OAuth sem access_token.');
  }
}

export function assertApplicationAccessToken(token: string, label: string): string {
  if (!token) {
    throw new BloqueioLaboratorio(
      `Access Token de teste ausente para ${label}. Preencha a variável correspondente no .env do laboratório com a credencial da aba Teste.`,
    );
  }
  if (/\s/.test(token)) {
    throw new BloqueioLaboratorio(`Access Token de ${label} contém espaços.`);
  }
  return token;
}

export function findLiveMode(value: unknown): boolean | null {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findLiveMode(item);
      if (found !== null) return found;
    }
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.live_mode === 'boolean') return record.live_mode;
  for (const child of Object.values(record)) {
    if (child && typeof child === 'object') {
      const found = findLiveMode(child);
      if (found !== null) return found;
    }
  }
  return null;
}

export function assertResponseIsNotProduction(body: unknown): void {
  if (findLiveMode(body) === true) {
    throw new BloqueioLaboratorio(
      'A resposta indica live_mode=true, ambiente de produção. Interrompa o teste e confira se a credencial veio da aba Teste.',
    );
  }
}

export function assertStoredTokenIsTest(token: { live_mode?: unknown; access_token?: unknown }): string {
  assertTestTokenResponse(token);
  return token.access_token as string;
}

export function assertTestAmount(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new BloqueioLaboratorio('O valor de teste precisa ser maior que zero.');
  }
  if (amount > VALOR_MAXIMO_TESTE) {
    throw new BloqueioLaboratorio(
      `Valor ${amount} acima do limite de teste de R$ ${VALOR_MAXIMO_TESTE.toFixed(2)}.`,
    );
  }
  return Math.round(amount * 100) / 100;
}

export function assertNoMarketplaceFee(payload: unknown): void {
  if (payload && typeof payload === 'object' && 'marketplace_fee' in payload) {
    throw new BloqueioLaboratorio(
      'marketplace_fee não pode ser enviado: o MVP não prevê comissão da Ladybug Labs.',
    );
  }
}

export function assertRefundConfirmed(confirmed: boolean): void {
  if (!confirmed) {
    throw new BloqueioLaboratorio(
      'Reembolso de teste exige --confirmar-reembolso-teste.',
    );
  }
}

const FORBIDDEN_PUBLIC_HOSTS = [
  /(^|\.)railway\.app$/i,
  /(^|\.)petmi\.app$/i,
  /(^|\.)vercel\.app$/i,
];

function parsePublicLaboratoryUrl(uri: string, label: string, expectedPath: string): URL {
  if (!uri) {
    throw new BloqueioLaboratorio(`${label} não configurada.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new BloqueioLaboratorio(`${label} inválida.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new BloqueioLaboratorio(`${label} precisa usar HTTPS.`);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new BloqueioLaboratorio(`${label} não pode conter credenciais, parâmetros ou fragmento.`);
  }
  if (parsed.pathname !== expectedPath) {
    throw new BloqueioLaboratorio(`${label} precisa terminar exatamente em ${expectedPath}.`);
  }
  if (
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    FORBIDDEN_PUBLIC_HOSTS.some((pattern) => pattern.test(parsed.hostname))
  ) {
    throw new BloqueioLaboratorio(
      `${label} aponta para endereço local, staging, produção ou serviço do Hub. Use somente o endereço HTTPS isolado do laboratório.`,
    );
  }
  if (/\/api\/public\/mercadopago\/webhook/i.test(parsed.pathname)) {
    throw new BloqueioLaboratorio('A rota de webhook do billing SaaS não pode ser usada pelo laboratório.');
  }
  return parsed;
}

export function assertRedirectUri(uri: string): string {
  parsePublicLaboratoryUrl(uri, 'URL de redirecionamento OAuth', '/oauth/callback');
  return uri;
}

export function assertWebhookUrl(uri: string): string {
  if (!uri) return uri;
  parsePublicLaboratoryUrl(uri, 'URL pública de webhook', '/webhooks/mercadopago');
  return uri;
}

export function isTestAccount(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const record = body as Record<string, unknown>;
  const tags = Array.isArray(record.tags) ? record.tags.map(String) : [];
  if (tags.includes('test_user')) return true;
  return typeof record.nickname === 'string' && /^TESTUSER/i.test(record.nickname);
}

/**
 * Verificação preventiva da conta autenticada, feita com GET /users/me
 * antes de qualquer consulta ou operação financeira.
 */
export function assertTestAccountIdentity(
  body: unknown,
  options: {
    expectedUserId?: string;
    forbiddenUserId?: string;
    tokenUserId?: string | number;
    label: string;
  },
): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BloqueioLaboratorio(
      `A consulta prévia de ${options.label} não identificou a conta. Nenhuma operação financeira foi enviada.`,
    );
  }
  const record = body as Record<string, unknown>;
  if (findLiveMode(record) === true) {
    throw new BloqueioLaboratorio(
      `A consulta prévia de ${options.label} indicou live_mode=true. Nenhuma operação financeira foi enviada.`,
    );
  }
  const accountId = record.id === undefined || record.id === null ? '' : String(record.id);
  if (!accountId) {
    throw new BloqueioLaboratorio(
      `A consulta prévia de ${options.label} não retornou o identificador da conta. Nenhuma operação financeira foi enviada.`,
    );
  }
  if (!isTestAccount(record)) {
    throw new BloqueioLaboratorio(
      `A conta ${accountId}, autenticada por ${options.label}, não foi identificada como conta de teste. Nenhuma operação financeira foi enviada.`,
    );
  }
  if (record.site_id !== 'MLB') {
    throw new BloqueioLaboratorio(
      `A conta ${accountId} não pertence ao site MLB. Nenhuma operação financeira foi enviada.`,
    );
  }
  if (
    options.tokenUserId !== undefined &&
    options.tokenUserId !== null &&
    String(options.tokenUserId) !== '' &&
    String(options.tokenUserId) !== accountId
  ) {
    throw new BloqueioLaboratorio(
      `O user_id do token OAuth (${String(options.tokenUserId)}) difere da conta retornada por GET /users/me (${accountId}). Nenhuma operação financeira foi enviada.`,
    );
  }
  if (options.expectedUserId && accountId !== options.expectedUserId) {
    throw new BloqueioLaboratorio(
      `A conta autenticada ${accountId} difere do User ID esperado ${options.expectedUserId}. Nenhuma operação financeira foi enviada.`,
    );
  }
  if (options.forbiddenUserId && accountId === options.forbiddenUserId) {
    throw new BloqueioLaboratorio(
      `A segunda autorização pertence à mesma conta ${accountId} da autorização principal. O isolamento entre contas não fica demonstrado.`,
    );
  }
  return accountId;
}

export function assertPkceVerifier(verifier: string | undefined): string {
  if (!verifier) {
    throw new BloqueioLaboratorio(
      'A autorização OAuth não tem code_verifier do PKCE. Gere uma nova URL de autorização com PKCE S256.',
    );
  }
  return verifier;
}

export function forbiddenBillingNames(): readonly string[] {
  return BILLING_VARIABLES;
}
