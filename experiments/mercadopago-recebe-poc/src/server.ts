import http from 'node:http';
import type { PocConfig } from './config.ts';
import { callApi, printResult } from './http.ts';
import { tokenRequestBody, validateCallback } from './oauth.ts';
import { acceptOAuthTokenResponse, assertLaboratoryReadyForApi } from './identity.ts';
import { assertTestExecutionAllowed, findLiveMode } from './guards.ts';
import { sanitize } from './sanitize.ts';
import { appendWebhook } from './storage.ts';
import { verifyWebhookSignature } from './webhook.ts';

function html(message: string): string {
  const escaped = message
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Laboratório PetMi Recebe</title><body><p>${escaped}</p></body></html>`;
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 256_000) throw new Error('Corpo grande demais.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function handleOAuthCallback(
  config: PocConfig,
  url: URL,
  res: http.ServerResponse,
  execute: boolean,
): Promise<void> {
  try {
    const callback = validateCallback(url.searchParams);
    if (!execute || !config.testExecutionAuthorized || !config.environmentDeclaredTest) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        html(
          'Código recebido e state conferido. A troca não foi enviada. Copie a URL completa da barra de endereço e execute oauth:trocar --url=<url> --executar.',
        ),
      );
      console.log('Callback OAuth recebido e state conferido. A troca está pendente.');
      console.log('O código de autorização não é exibido no terminal. Copie a URL completa da barra de endereço do navegador.');
      return;
    }
    assertTestExecutionAllowed(config, true);
    assertLaboratoryReadyForApi(config);

    const result = await callApi({
      method: 'POST',
      path: '/oauth/token',
      body: tokenRequestBody(config, {
        grant_type: 'authorization_code',
        code: callback.code,
        redirect_uri: callback.redirectUri,
        code_verifier: callback.verifier || undefined,
      }),
      evidenceName: `oauth-troca-${callback.alias}`,
    });
    if (!result.ok) {
      printResult('Troca OAuth recusada', result);
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html('A troca do código foi recusada. Veja o terminal do laboratório.'));
      return;
    }
    const stored = await acceptOAuthTokenResponse(config, callback.alias, result);
    console.log(
      `Token de teste salvo para a conta "${callback.alias}" depois da verificação da conta de teste ${stored.verified_account_id}. user_id=${stored.user_id ?? 'ausente'} live_mode=${stored.live_mode} scope=${stored.scope ?? 'ausente'}`,
    );
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html('Conta de teste conectada ao laboratório. Você pode fechar esta página.'));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Falha no callback.';
    console.error(message);
    res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html(message));
  }
}

async function handleWebhook(
  config: PocConfig,
  req: http.IncomingMessage,
  url: URL,
  res: http.ServerResponse,
): Promise<void> {
  const raw = await readBody(req);
  let body: unknown = raw;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = raw;
  }
  const bodyDataId =
    body && typeof body === 'object'
      ? String(((body as Record<string, unknown>).data as Record<string, unknown> | undefined)?.id ?? '')
      : '';
  const dataId = url.searchParams.get('data.id') ?? url.searchParams.get('id') ?? bodyDataId;
  const signatureHeader = String(req.headers['x-signature'] ?? '');
  const requestId = String(req.headers['x-request-id'] ?? '');
  const secondApplication = url.pathname === '/webhooks/mercadopago/aplicacao2';
  const secret = secondApplication ? config.webhookSecret2 : config.webhookSecret;
  const signatureMatches = verifyWebhookSignature({
    secret,
    signatureHeader,
    requestId,
    dataId,
  });
  const productionNotification = findLiveMode(body) === true;
  const notifiedApplication =
    body && typeof body === 'object'
      ? String((body as Record<string, unknown>).application_id ?? '')
      : '';
  const applicationMismatch =
    !secondApplication &&
    Boolean(config.applicationId) &&
    Boolean(notifiedApplication) &&
    notifiedApplication !== config.applicationId;
  const signatureValid = signatureMatches && !productionNotification && !applicationMismatch;

  appendWebhook({
    received_at: new Date().toISOString(),
    query: Object.fromEntries(url.searchParams.entries()),
    request_id: requestId,
    signature_present: Boolean(signatureHeader),
    signature_valid: signatureValid,
    signature_matches: signatureMatches,
    production_notification: productionNotification,
    application_mismatch: applicationMismatch,
    endpoint_application: secondApplication ? 'aplicacao2' : 'aplicacao',
    secret_configured: Boolean(secret),
    body,
  });

  console.log(
    `Webhook recebido. assinatura_valida=${signatureValid} data.id=${dataId || 'ausente'}`,
  );
  console.log(JSON.stringify(sanitize(body), null, 2));

  res.writeHead(signatureValid ? 200 : 401, {
    'Content-Type': 'application/json',
  });
  res.end(JSON.stringify({ received: true, signature_valid: signatureValid }));
}

export function startServer(config: PocConfig, executeOAuth: boolean): http.Server {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${config.port}`);
    if (req.method === 'GET' && url.pathname === '/oauth/callback') {
      void handleOAuthCallback(config, url, res, executeOAuth);
      return;
    }
    if (
      req.method === 'POST' &&
      (url.pathname === '/webhooks/mercadopago' || url.pathname === '/webhooks/mercadopago/aplicacao2')
    ) {
      void handleWebhook(config, req, url, res).catch((error) => {
        console.error(error instanceof Error ? error.message : error);
        res.writeHead(400);
        res.end();
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html('Laboratório local do PetMi Recebe com Mercado Pago em execução.'));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.listen(config.port, '127.0.0.1', () => {
    console.log(`Laboratório ouvindo em http://127.0.0.1:${config.port}`);
    console.log(`Webhook local da aplicação principal: http://127.0.0.1:${config.port}/webhooks/mercadopago`);
    console.log(`Webhook local da segunda aplicação: http://127.0.0.1:${config.port}/webhooks/mercadopago/aplicacao2`);
    console.log(`Callback OAuth: http://127.0.0.1:${config.port}/oauth/callback`);
    console.log(
      executeOAuth && config.testExecutionAuthorized && config.environmentDeclaredTest
        ? 'Troca automática do código OAuth habilitada para teste. O token só é salvo após confirmar live_mode=false e conta de teste.'
        : 'Troca automática do código OAuth desabilitada.',
    );
    console.log('Para encerrar, pressione Ctrl+C.');
  });
  return server;
}
