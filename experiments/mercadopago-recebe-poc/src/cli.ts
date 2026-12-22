import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ENV_FILE, OUT_DIR, loadConfig, type PocConfig } from './config.ts';
import {
  assertRefundConfirmed,
  assertNoBillingCredentials,
  assertResponseIsNotProduction,
  assertTestExecutionAllowed,
  BloqueioLaboratorio,
  findLiveMode,
} from './guards.ts';
import {
  acceptOAuthTokenResponse,
  assertLaboratoryReadyForApi,
  loadOAuthTestToken,
  verifiedOAuthTokenForCall,
} from './identity.ts';
import {
  buildSignatureManifest,
} from './webhook.ts';
import { callApi, printResult, type ApiResult } from './http.ts';
import {
  buildAuthorizationUrl,
  tokenRequestBody,
  validateCallback,
} from './oauth.ts';
import {
  buildOrderPayload,
  buildPreferenceExpirationUpdate,
  buildPreferencePayload,
  extractFinancialSummary,
  type PayerScenario,
} from './payloads.ts';
import { sanitize } from './sanitize.ts';
import { startServer } from './server.ts';
import { SPIKES } from './spikes.ts';
import {
  assertCredentialNotBlocked,
  blockCredentialAfterProductionResponse,
  loadToken,
  saveEvidence,
} from './storage.ts';

type Args = {
  command: string;
  flags: Map<string, string | true>;
};

function parseArgs(argv: string[]): Args {
  const [command = 'ajuda', ...rest] = argv;
  const flags = new Map<string, string | true>();
  for (const arg of rest) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq === -1) flags.set(arg.slice(2), true);
    else flags.set(arg.slice(2, eq), arg.slice(eq + 1));
  }
  return { command, flags };
}

function flag(args: Args, name: string): string | undefined {
  const value = args.flags.get(name);
  return typeof value === 'string' ? value : undefined;
}

function has(args: Args, name: string): boolean {
  return args.flags.has(name);
}

function requireFlag(args: Args, name: string): string {
  const value = flag(args, name);
  if (!value) throw new BloqueioLaboratorio(`Informe --${name}=...`);
  return value;
}

function account(args: Args): string {
  return flag(args, 'conta') ?? 'vendedor';
}

async function sellerTokenForExecution(
  args: Args,
  config: PocConfig,
  alias: string,
): Promise<{ token?: string; accountId?: string }> {
  if (has(args, 'credenciais-proprias')) {
    throw new BloqueioLaboratorio(
      'O modelo de credenciais próprias está preservado somente como documentação histórica. O fluxo do laboratório usa o token OAuth da conta de teste.',
    );
  }
  if (!has(args, 'executar')) return {};
  assertTestExecutionAllowed(config, true);
  assertLaboratoryReadyForApi(config);
  const verified = await verifiedOAuthTokenForCall(config, alias);
  const second = loadToken('vendedor2');
  const primary = loadToken('vendedor');
  if (
    primary?.access_token &&
    second?.access_token &&
    primary.access_token === second.access_token
  ) {
    throw new BloqueioLaboratorio(
      'As duas autorizações OAuth estão salvas com o mesmo token. O teste de isolamento exige autorizações distintas.',
    );
  }
  console.log(
    `Verificação preventiva concluída: token OAuth de teste e conta de teste ${verified.accountId}.`,
  );
  return verified;
}

function payerScenario(args: Args, config: PocConfig): PayerScenario {
  if (has(args, 'email-conta-teste')) {
    if (!config.buyerTestEmail) {
      throw new BloqueioLaboratorio('Configure HUB_RECEBE_MP_POC_BUYER_TEST_EMAIL com o e-mail da conta de teste compradora.');
    }
    return { kind: 'email-conta-teste', email: config.buyerTestEmail };
  }
  if (has(args, 'email-diferente')) {
    const email = flag(args, 'email-diferente');
    if (!email) {
      throw new BloqueioLaboratorio(
        'Informe --email-diferente=<e-mail de conta de teste diferente do e-mail do comprador>.',
      );
    }
    return { kind: 'email-diferente-do-cadastro', email };
  }
  return { kind: 'sem-email' };
}

function executionAllowed(args: Args, config: PocConfig): boolean {
  if (!has(args, 'executar')) return false;
  assertTestExecutionAllowed(config, true);
  return true;
}

function showDryRun(label: string, request: unknown): void {
  console.log(`\n${label} — simulação, nenhuma requisição foi enviada.`);
  console.log(JSON.stringify(sanitize(request), null, 2));
  console.log('Para enviar em ambiente de teste, acrescente --executar e libere HUB_RECEBE_MP_POC_EXECUCAO_TESTE=autorizada.');
}

async function send(
  args: Args,
  config: PocConfig,
  label: string,
  request: Parameters<typeof callApi>[0] & { preflightDone?: boolean },
): Promise<ApiResult | null> {
  if (!executionAllowed(args, config)) {
    showDryRun(label, {
      method: request.method,
      path: request.path,
      query: request.query,
      headers: request.headers,
      body: request.body,
    });
    return null;
  }
  assertLaboratoryReadyForApi(config);
  assertCredentialNotBlocked(request.token);

  if (request.path !== '/oauth/token' && !request.token) {
    throw new BloqueioLaboratorio(
      'A chamada exige token OAuth de teste previamente validado. Nenhuma requisição foi enviada.',
    );
  }
  if (request.token && request.preflightDone !== true) {
    throw new BloqueioLaboratorio(
      'A chamada foi bloqueada porque a verificação preventiva da conta de teste não foi concluída.',
    );
  }

  const result = await callApi(request);
  printResult(label, result);
  if (findLiveMode(result.body) === true && request.token) {
    blockCredentialAfterProductionResponse(request.token);
  }
  assertResponseIsNotProduction(result.body);
  return result;
}

function printFinancial(result: ApiResult | null): void {
  if (!result || !result.body || typeof result.body !== 'object') return;
  const body = result.body as Record<string, unknown>;
  if (Array.isArray(body.results)) {
    for (const payment of body.results) {
      console.log(JSON.stringify(sanitize(extractFinancialSummary(payment)), null, 2));
    }
    return;
  }
  if ('transaction_amount' in body || 'fee_details' in body) {
    console.log('Resumo financeiro:');
    console.log(JSON.stringify(sanitize(extractFinancialSummary(body)), null, 2));
  }
}

function help(): void {
  console.log(`Laboratório isolado — PetMi Recebe + Mercado Pago

Sem --executar, os comandos de API apenas mostram a requisição.

Configuração
  verificar-config
  spikes

OAuth centralizado com PKCE — fluxo principal
  oauth:url [--conta=vendedor|vendedor2]
  oauth:servidor [--executar]
  oauth:trocar --url=<url de retorno> [--executar] [--sem-verifier]
  oauth:renovar [--conta=vendedor] [--executar]
  oauth:renovar-token-anterior [--conta=vendedor] [--executar]
  oauth:renovar-simultaneo [--conta=vendedor] [--executar]
  oauth:escopos [--conta=vendedor]
  conta [--conta=vendedor] [--executar]

Preferences (somente comparação; fluxo legado)
  preferencia:criar [--conta=vendedor] [--sem-email | --email-conta-teste | --email-diferente=<email de teste>]
                    [--valor=5] [--expira-min=30] [--excluir-boleto] [--referencia=...] [--executar]
  preferencia:consultar --id=<preferencia> [--conta=vendedor] [--executar]
  preferencia:expirar --id=<preferencia> [--conta=vendedor] [--executar]

Orders (prioridade)
  order:criar [--conta=vendedor] [--sem-email | --email-conta-teste | --email-diferente=<email de teste>]
              [--valor=5] [--expiracao=PT30M] [--referencia=...] [--idempotencia=...] [--executar]
  order:consultar --id=<order> [--conta=vendedor] [--executar]
  order:cancelar --id=<order> [--conta=vendedor] [--executar]
  order:reembolsar --id=<order> [--valor=1] --confirmar-reembolso-teste [--executar]

Pagamentos
  pagamento:consultar --id=<payment_id> [--conta=vendedor] [--executar]
  pagamento:buscar --referencia=<external_reference> [--conta=vendedor] [--executar]
  pagamento:reembolsar --id=<payment_id> [--valor=1] --confirmar-reembolso-teste [--executar]
  merchant-order:consultar --id=<merchant_order_id> [--conta=vendedor] [--executar]

Conta autorizada por OAuth
  conta [--conta=vendedor|vendedor2] [--executar]

As chamadas usam somente o token OAuth de teste salvo depois da autorização.
O modelo de credenciais próprias não é executado pelo laboratório.

Webhooks locais
  webhook:servidor
  webhook:simular [--id=<order>] [--conta=vendedor|vendedor2] [--assinatura-invalida]
`);
}

function checkConfig(config: PocConfig): void {
  const status = (value: string) => (value ? 'preenchido' : 'vazio');
  console.log(`Arquivo de configuração: ${ENV_FILE} (${fs.existsSync(ENV_FILE) ? 'encontrado' : 'ausente; copie .env.example'})`);
  console.log('Fluxo principal: OAuth centralizado com PKCE S256.');
  console.log(`Client ID da aplicação PetMi Recebe: ${status(config.clientId)}`);
  console.log(`Client secret da aplicação PetMi Recebe: ${status(config.clientSecret)}`);
  console.log(`URL de redirecionamento OAuth: ${config.redirectUri || 'vazia'}`);
  console.log(`URL pública de webhook: ${config.webhookUrl || 'vazia'}`);
  console.log(`Ambiente declarado como teste: ${config.environmentDeclaredTest ? 'sim' : 'não'}`);
  console.log(`Número da aplicação: ${config.applicationId || 'vazio'}`);
  console.log(`Segredo de webhook da aplicação: ${status(config.webhookSecret)}`);
  console.log(`Segredo de webhook da segunda aplicação: ${status(config.webhookSecret2)}`);
  if (config.accessToken || config.accessToken2) {
    console.log(
      'Access Token da aplicação encontrado no .env. Ele pertence ao registro histórico de credenciais próprias e não é usado nas chamadas.',
    );
  }
  for (const alias of ['vendedor', 'vendedor2']) {
    const token = loadToken(alias);
    console.log(
      `Token OAuth salvo para ${alias}: ${
        token
          ? `presente; live_mode=${token.live_mode}; conta de teste confirmada=${token.test_account_verified === true ? 'sim' : 'não'}`
          : 'ausente'
      }`,
    );
  }
  console.log(`Porta local: ${config.port}`);
  console.log(`Execução de teste liberada: ${config.testExecutionAuthorized ? 'sim' : 'não'}`);
  console.log(`User ID esperado da conta recebedora: ${config.sellerUserId || 'vazio'}`);
  console.log(`E-mail da conta compradora de teste: ${status(config.buyerTestEmail)}`);
  if (config.billingVariablesPresentInEnvFile.length > 0) {
    console.log(
      `ATENÇÃO: variáveis do billing encontradas no .env do laboratório: ${config.billingVariablesPresentInEnvFile.join(', ')}`,
    );
  } else {
    console.log('Variáveis do billing SaaS no .env do laboratório: nenhuma');
  }
  console.log(`Saída local ignorada pelo Git: ${OUT_DIR}`);
}

function listSpikes(): void {
  for (const spike of SPIKES) {
    console.log(`\n${spike.id} [${spike.grupo}] ${spike.objetivo}`);
    console.log(`  Critério: ${spike.criterio}`);
    if (spike.comandos.length > 0) console.log(`  Comandos: ${spike.comandos.join(' | ')}`);
    if (spike.observacaoManual) console.log(`  Manual: ${spike.observacaoManual}`);
  }
}

function previousRefreshPath(alias: string): string {
  return path.join(OUT_DIR, `oauth-${alias}-refresh-anterior.json`);
}

async function refresh(
  args: Args,
  config: PocConfig,
  refreshToken: string,
  alias: string,
  label: string,
): Promise<ApiResult | null> {
  return send(args, config, label, {
    method: 'POST',
    path: '/oauth/token',
    body: tokenRequestBody(config, { grant_type: 'refresh_token', refresh_token: refreshToken }),
    evidenceName: label.replace(/[^a-z0-9]+/gi, '-'),
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();

  switch (args.command) {
    case 'ajuda':
    case '--help':
    case '-h':
      help();
      return;

    case 'verificar-config':
      checkConfig(config);
      return;

    case 'spikes':
      listSpikes();
      return;

    case 'oauth:url': {
      assertNoBillingCredentials(config);
      const url = buildAuthorizationUrl(config, account(args), { pkce: !has(args, 'sem-pkce') });
      console.log('Abra esta URL em uma janela anônima e entre com a conta de teste vendedora:');
      console.log(url);
      console.log(`Conta local: ${account(args)}`);
      console.log('O código retornado vale 10 minutos.');
      return;
    }

    case 'oauth:servidor':
    case 'webhook:servidor':
      startServer(config, has(args, 'executar'));
      return;

    case 'webhook:simular': {
      const alias = account(args);
      const secret = alias === 'vendedor2' || alias === 'aplicacao2'
        ? config.webhookSecret2
        : config.webhookSecret;
      if (!secret) {
        throw new BloqueioLaboratorio(
          'Configure o segredo de webhook da aplicação escolhida para assinar a notificação simulada.',
        );
      }
      const dataId = flag(args, 'id') ?? 'ORDTSTSIMULADO01';
      const requestId = crypto.randomUUID();
      const ts = String(Date.now());
      const manifest = buildSignatureManifest({ dataId, requestId, ts });
      const signature = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
      const invalidLastCharacter = signature.endsWith('0') ? '1' : '0';
      const sentSignature = has(args, 'assinatura-invalida')
        ? `${signature.slice(0, -1)}${invalidLastCharacter}`
        : signature;
      const body = {
        action: 'order.updated',
        api_version: 'v1',
        application_id:
          alias === 'vendedor2' || alias === 'aplicacao2'
            ? undefined
            : config.applicationId || undefined,
        data: { id: dataId },
        date_created: new Date().toISOString(),
        live_mode: false,
        type: 'order',
        user_id: config.sellerUserId || undefined,
      };
      const webhookPath =
        alias === 'vendedor2' || alias === 'aplicacao2'
          ? '/webhooks/mercadopago/aplicacao2'
          : '/webhooks/mercadopago';
      const targetPath = flag(args, 'destino') === 'aplicacao2'
        ? '/webhooks/mercadopago/aplicacao2'
        : flag(args, 'destino') === 'aplicacao'
          ? '/webhooks/mercadopago'
          : webhookPath;
      const target = `http://127.0.0.1:${config.port}${targetPath}?data.id=${encodeURIComponent(dataId)}&type=order`;
      const response = await fetch(target, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-signature': `ts=${ts},v1=${sentSignature}`,
          'x-request-id': requestId,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const responseText = await response.text();
      console.log(`Notificação simulada enviada somente para ${target}`);
      console.log(`Conta usada para assinar: ${alias}`);
      console.log(`Assinatura enviada como inválida: ${has(args, 'assinatura-invalida') ? 'sim' : 'não'}`);
      console.log(`HTTP ${response.status}`);
      console.log(responseText);
      saveEvidence('webhook-simulado', {
        target,
        alias,
        invalid_signature: has(args, 'assinatura-invalida'),
        body,
        response_status: response.status,
        response: responseText,
      });
      return;
    }

    case 'oauth:trocar': {
      const returned = new URL(requireFlag(args, 'url'), 'http://127.0.0.1');
      const callback = validateCallback(returned.searchParams);
      const body = tokenRequestBody(config, {
        grant_type: 'authorization_code',
        code: callback.code,
        redirect_uri: callback.redirectUri,
        code_verifier: has(args, 'sem-verifier') ? undefined : callback.verifier || undefined,
        omitVerifierForNegativeTest: has(args, 'sem-verifier'),
      });
      const result = await send(args, config, 'Troca do código OAuth', {
        method: 'POST',
        path: '/oauth/token',
        body,
        evidenceName: `oauth-troca-${callback.alias}`,
      });
      if (result?.ok && has(args, 'sem-verifier')) {
        console.log(
          'A troca sem code_verifier foi aceita. O token não foi salvo, porque o fluxo exige PKCE. Registre este resultado no spike OA2.',
        );
      } else if (result?.ok) {
        const stored = await acceptOAuthTokenResponse(config, callback.alias, result);
        console.log(
          `Token de teste salvo para "${callback.alias}" depois da verificação da conta de teste ${stored.verified_account_id}. user_id=${stored.user_id ?? 'ausente'}; live_mode=${stored.live_mode}; scope=${stored.scope ?? 'ausente'}`,
        );
      }
      return;
    }

    case 'oauth:renovar': {
      const alias = account(args);
      const token = loadOAuthTestToken(alias);
      if (!token.refresh_token) throw new BloqueioLaboratorio(`A conta "${alias}" não tem refresh token salvo.`);
      if (executionAllowed(args, config)) {
        fs.mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });
        fs.writeFileSync(
          previousRefreshPath(alias),
          JSON.stringify({ refresh_token: token.refresh_token }),
          { mode: 0o600 },
        );
      }
      const result = await refresh(args, config, token.refresh_token, alias, `Renovação OAuth ${alias}`);
      if (result?.ok) {
        const stored = await acceptOAuthTokenResponse(config, alias, result);
        console.log(`Novos tokens de teste salvos para "${alias}" depois da verificação da conta ${stored.verified_account_id}. user_id=${stored.user_id ?? 'ausente'}`);
      }
      return;
    }

    case 'oauth:renovar-token-anterior': {
      const alias = account(args);
      const file = previousRefreshPath(alias);
      if (!fs.existsSync(file)) {
        throw new BloqueioLaboratorio('Não há refresh token anterior salvo. Execute oauth:renovar antes.');
      }
      const previous = JSON.parse(fs.readFileSync(file, 'utf8')) as { refresh_token: string };
      await refresh(args, config, previous.refresh_token, alias, `Renovação com refresh token anterior ${alias}`);
      return;
    }

    case 'oauth:renovar-simultaneo': {
      const alias = account(args);
      const token = loadOAuthTestToken(alias);
      if (!token.refresh_token) throw new BloqueioLaboratorio(`A conta "${alias}" não tem refresh token salvo.`);
      if (!executionAllowed(args, config)) {
        showDryRun('Duas renovações simultâneas', { grant_type: 'refresh_token', chamadas: 2 });
        return;
      }
      const body = tokenRequestBody(config, {
        grant_type: 'refresh_token',
        refresh_token: token.refresh_token,
      });
      assertLaboratoryReadyForApi(config);
      const results = await Promise.all([
        callApi({ method: 'POST', path: '/oauth/token', body, evidenceName: `oauth-simultaneo-1-${alias}` }),
        callApi({ method: 'POST', path: '/oauth/token', body, evidenceName: `oauth-simultaneo-2-${alias}` }),
      ]);
      results.forEach((result, index) => printResult(`Renovação simultânea ${index + 1}`, result));
      const successes = results.filter((result) => result.ok);
      console.log(`Renovações aceitas: ${successes.length} de 2.`);
      for (const result of successes) {
        if (result.body && typeof result.body === 'object' && (result.body as Record<string, unknown>).live_mode === true) {
          const access = (result.body as Record<string, unknown>).access_token;
          if (typeof access === 'string') blockCredentialAfterProductionResponse(access);
        }
      }
      const last = successes.at(-1);
      if (last) {
        try {
          const stored = await acceptOAuthTokenResponse(config, alias, last);
          console.log(`Token da última renovação aceita foi salvo depois da verificação da conta de teste ${stored.verified_account_id}.`);
        } catch (error) {
          console.log(error instanceof Error ? error.message : String(error));
        }
      }
      return;
    }

    case 'oauth:escopos': {
      const token = loadToken(account(args));
      if (!token) throw new BloqueioLaboratorio('Conta sem token salvo.');
      console.log(`Escopos: ${token.scope ?? 'ausente'}`);
      console.log(`live_mode: ${token.live_mode}`);
      console.log(`user_id: ${token.user_id ?? 'ausente'}`);
      console.log(`refresh_token presente: ${token.refresh_token ? 'sim' : 'não'}`);
      return;
    }

    case 'conta': {
      const alias = account(args);
      const token = has(args, 'executar') ? (await sellerTokenForExecution(args, config, alias)).token : undefined;
      const result = await send(args, config, `Conta ${alias}`, {
        method: 'GET',
        path: '/users/me',
        token,
        preflightDone: true,
        evidenceName: `conta-${alias}`,
      });
      if (result?.body && typeof result.body === 'object') {
        const id = String((result.body as Record<string, unknown>).id ?? '');
        console.log(`id da conta autenticada: ${id || 'ausente'}`);
        if (alias === 'vendedor' || alias === 'aplicacao') {
          if (!config.sellerUserId) {
            console.log('User ID esperado não configurado. A identidade da conta recebedora ainda não foi comparada.');
          } else {
            console.log(
              id === config.sellerUserId
                ? 'Identidade da conta recebedora confere com HUB_RECEBE_MP_POC_SELLER_USER_ID.'
                : `Identidade divergente. Esperado ${config.sellerUserId}, retornado ${id || 'ausente'}.`,
            );
          }
        } else if (config.sellerUserId && id) {
          console.log(
            id === config.sellerUserId
              ? 'A segunda credencial pertence à mesma conta da aplicação principal. O isolamento entre contas distintas não fica demonstrado.'
              : 'A segunda credencial pertence a uma conta diferente da aplicação principal.',
          );
        }
      }
      return;
    }

    case 'preferencia:criar': {
      const alias = account(args);
      const expires = flag(args, 'expira-min');
      const amount = flag(args, 'valor');
      const payload = buildPreferencePayload({
        amount: amount ? Number(amount) : undefined,
        externalReference: flag(args, 'referencia'),
        payer: payerScenario(args, config),
        expiresInMinutes: expires ? Number(expires) : undefined,
        excludeBoleto: has(args, 'excluir-boleto'),
        notificationUrl: config.webhookUrl || undefined,
      });
      const result = await send(args, config, 'Criar preferência', {
        method: 'POST',
        path: '/checkout/preferences',
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        body: payload,
        evidenceName: 'preferencia-criar',
      });
      if (result?.body && typeof result.body === 'object') {
        const body = result.body as Record<string, unknown>;
        console.log(`id: ${body.id ?? 'ausente'}`);
        console.log(`external_reference: ${body.external_reference ?? payload.external_reference}`);
        console.log(`collector_id: ${body.collector_id ?? 'ausente'}`);
        console.log(`sandbox_init_point: ${body.sandbox_init_point ?? 'ausente'}`);
        console.log(`marketplace_fee retornado: ${body.marketplace_fee ?? 'ausente'}`);
      }
      return;
    }

    case 'preferencia:consultar': {
      const id = requireFlag(args, 'id');
      const alias = account(args);
      const result = await send(args, config, 'Consultar preferência', {
        method: 'GET',
        path: `/checkout/preferences/${encodeURIComponent(id)}`,
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        evidenceName: 'preferencia-consultar',
      });
      if (result?.body && typeof result.body === 'object') {
        const body = result.body as Record<string, unknown>;
        console.log(`collector_id: ${body.collector_id ?? 'ausente'}`);
        console.log(`marketplace_fee: ${body.marketplace_fee ?? 'ausente'}`);
        console.log(`expiration_date_to: ${body.expiration_date_to ?? 'ausente'}`);
      }
      return;
    }

    case 'preferencia:expirar': {
      const id = requireFlag(args, 'id');
      const alias = account(args);
      const payload = buildPreferenceExpirationUpdate(new Date(Date.now() - 60_000));
      await send(args, config, 'Antecipar expiração da preferência', {
        method: 'PUT',
        path: `/checkout/preferences/${encodeURIComponent(id)}`,
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        body: payload,
        evidenceName: 'preferencia-expirar',
      });
      return;
    }

    case 'order:criar': {
      const alias = account(args);
      const amount = flag(args, 'valor');
      const payload = buildOrderPayload({
        amount: amount ? Number(amount) : undefined,
        externalReference: flag(args, 'referencia'),
        payer: payerScenario(args, config),
        expirationTime: flag(args, 'expiracao'),
      });
      const idempotency = flag(args, 'idempotencia') ?? crypto.randomUUID();
      const result = await send(args, config, 'Criar order', {
        method: 'POST',
        path: '/v1/orders',
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        headers: { 'X-Idempotency-Key': idempotency },
        body: payload,
        evidenceName: 'order-criar',
      });
      console.log(`X-Idempotency-Key: ${idempotency}`);
      if (result?.body && typeof result.body === 'object') {
        const body = result.body as Record<string, unknown>;
        const integration = (body.integration_data ?? {}) as Record<string, unknown>;
        console.log(`id: ${body.id ?? 'ausente'}`);
        console.log(`user_id: ${body.user_id ?? 'ausente'}`);
        console.log(`application_id: ${integration.application_id ?? 'ausente'}`);
        console.log(`checkout_url: ${body.checkout_url ?? 'ausente'}`);
        if (
          (alias === 'vendedor' || alias === 'aplicacao') &&
          config.sellerUserId &&
          body.user_id !== undefined &&
          String(body.user_id) !== config.sellerUserId
        ) {
          console.log(
            `Atenção: user_id da order (${String(body.user_id)}) difere do User ID esperado (${config.sellerUserId}).`,
          );
        }
        if (
          (alias === 'vendedor' || alias === 'aplicacao') &&
          config.applicationId &&
          integration.application_id !== undefined &&
          String(integration.application_id) !== config.applicationId
        ) {
          console.log(
            `Atenção: application_id da order (${String(integration.application_id)}) difere do número esperado (${config.applicationId}).`,
          );
        }
      }
      return;
    }

    case 'order:consultar': {
      const id = requireFlag(args, 'id');
      const alias = account(args);
      await send(args, config, 'Consultar order', {
        method: 'GET',
        path: `/v1/orders/${encodeURIComponent(id)}`,
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        evidenceName: 'order-consultar',
      });
      return;
    }

    case 'order:cancelar': {
      const id = requireFlag(args, 'id');
      const alias = account(args);
      await send(args, config, 'Cancelar order', {
        method: 'POST',
        path: `/v1/orders/${encodeURIComponent(id)}/cancel`,
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        headers: { 'X-Idempotency-Key': crypto.randomUUID() },
        evidenceName: 'order-cancelar',
      });
      return;
    }

    case 'order:reembolsar': {
      assertRefundConfirmed(has(args, 'confirmar-reembolso-teste'));
      const id = requireFlag(args, 'id');
      const alias = account(args);
      const amount = flag(args, 'valor');
      const body = amount
        ? { transactions: [{ id: requireFlag(args, 'transacao'), amount: Number(amount).toFixed(2) }] }
        : undefined;
      await send(args, config, 'Reembolsar order de teste', {
        method: 'POST',
        path: `/v1/orders/${encodeURIComponent(id)}/refund`,
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        headers: { 'X-Idempotency-Key': crypto.randomUUID() },
        body,
        evidenceName: 'order-reembolsar',
      });
      return;
    }

    case 'pagamento:consultar': {
      const id = requireFlag(args, 'id');
      if (!/^[0-9]+$/.test(id)) throw new BloqueioLaboratorio('O id do pagamento deve ser numérico.');
      const alias = account(args);
      const result = await send(args, config, 'Consultar pagamento', {
        method: 'GET',
        path: `/v1/payments/${id}`,
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        evidenceName: 'pagamento-consultar',
      });
      printFinancial(result);
      if (
        result &&
        config.sellerUserId &&
        (alias === 'vendedor' || alias === 'aplicacao') &&
        result.body &&
        typeof result.body === 'object'
      ) {
        const collector = String((result.body as Record<string, unknown>).collector_id ?? '');
        console.log(
          `Recebedor confere com HUB_RECEBE_MP_POC_SELLER_USER_ID: ${collector === config.sellerUserId ? 'sim' : 'não'}`,
        );
      }
      return;
    }

    case 'pagamento:buscar': {
      const reference = requireFlag(args, 'referencia');
      const alias = account(args);
      const result = await send(args, config, 'Buscar pagamentos por referência', {
        method: 'GET',
        path: '/v1/payments/search',
        query: { external_reference: reference, sort: 'date_created', criteria: 'desc' },
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        evidenceName: 'pagamento-buscar',
      });
      printFinancial(result);
      return;
    }

    case 'merchant-order:consultar': {
      const id = requireFlag(args, 'id');
      if (!/^[0-9]+$/.test(id)) throw new BloqueioLaboratorio('O id da merchant order deve ser numérico.');
      const alias = account(args);
      await send(args, config, 'Consultar merchant order', {
        method: 'GET',
        path: `/merchant_orders/${id}`,
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        evidenceName: 'merchant-order-consultar',
      });
      return;
    }

    case 'pagamento:reembolsar': {
      assertRefundConfirmed(has(args, 'confirmar-reembolso-teste'));
      const id = requireFlag(args, 'id');
      if (!/^[0-9]+$/.test(id)) throw new BloqueioLaboratorio('O id do pagamento deve ser numérico.');
      const alias = account(args);
      const amount = flag(args, 'valor');
      await send(args, config, 'Reembolsar pagamento de teste', {
        method: 'POST',
        path: `/v1/payments/${id}/refunds`,
        token: (await sellerTokenForExecution(args, config, alias)).token,
        preflightDone: true,
        headers: { 'X-Idempotency-Key': crypto.randomUUID() },
        body: amount ? { amount: Number(amount) } : {},
        evidenceName: 'pagamento-reembolsar',
      });
      return;
    }

    default:
      console.error(`Comando desconhecido: ${args.command}`);
      help();
      process.exitCode = 1;
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  saveEvidence('erro', { message });
  process.exitCode = 1;
});
