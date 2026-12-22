import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parseEnvFile, type PocConfig } from './config.ts';
import {
  assertAllowedUrl,
  assertNoBillingCredentials,
  assertNoMarketplaceFee,
  assertRefundConfirmed,
  assertTestAmount,
  assertTestExecutionAllowed,
  assertTestTokenResponse,
  assertApplicationAccessToken,
  assertResponseIsNotProduction,
  assertRedirectUri,
  assertWebhookUrl,
  assertTestAccountIdentity,
  BloqueioLaboratorio,
} from './guards.ts';
import { persistTokenResponse } from './oauth.ts';
import { assertDistinctApplicationTokens } from './storage.ts';
import fs from 'node:fs';
import { buildAuthorizationUrl, createPkce, tokenRequestBody } from './oauth.ts';
import { pendingPath } from './storage.ts';
import { buildOrderPayload, buildPreferencePayload, extractFinancialSummary } from './payloads.ts';
import { sanitize } from './sanitize.ts';
import { SPIKES } from './spikes.ts';
import { buildSignatureManifest, verifyWebhookSignature } from './webhook.ts';

function config(overrides: Partial<PocConfig> = {}): PocConfig {
  return {
    clientId: '',
    clientSecret: '',
    webhookSecret: '',
    redirectUri: '',
    webhookUrl: '',
    port: 8787,
    testExecutionAuthorized: false,
    sellerUserId: '',
    buyerTestEmail: '',
    billingVariablesPresentInEnvFile: [],
    accessToken: '',
    accessToken2: '',
    applicationId: '',
    environmentDeclaredTest: false,
    webhookSecret2: '',
    ...overrides,
  };
}

test('permite somente caminhos previstos da API do Mercado Pago', () => {
  assert.equal(assertAllowedUrl('https://api.mercadopago.com/checkout/preferences').pathname, '/checkout/preferences');
  assert.equal(assertAllowedUrl('https://api.mercadopago.com/v1/orders/ORD123/cancel').pathname, '/v1/orders/ORD123/cancel');
  assert.throws(() => assertAllowedUrl('https://api.mercadopago.com/preapproval'), BloqueioLaboratorio);
  assert.throws(() => assertAllowedUrl('https://exemplo.com/checkout/preferences'), BloqueioLaboratorio);
  assert.throws(() => assertAllowedUrl('http://api.mercadopago.com/users/me'), BloqueioLaboratorio);
});

test('recusa variáveis do billing no arquivo do laboratório', () => {
  assert.throws(
    () => assertNoBillingCredentials(config({ billingVariablesPresentInEnvFile: ['MERCADOPAGO_ACCESS_TOKEN'] })),
    BloqueioLaboratorio,
  );
  const parsed = parseEnvFile('MERCADOPAGO_ACCESS_TOKEN=abc\nHUB_RECEBE_MP_POC_CLIENT_ID=123\n');
  assert.equal(parsed.HUB_RECEBE_MP_POC_CLIENT_ID, '123');
});

test('chamadas exigem confirmação e liberação de teste', () => {
  assert.throws(() => assertTestExecutionAllowed(config({ testExecutionAuthorized: true }), false), BloqueioLaboratorio);
  assert.throws(() => assertTestExecutionAllowed(config(), true), BloqueioLaboratorio);
  assert.doesNotThrow(() =>
    assertTestExecutionAllowed(config({ testExecutionAuthorized: true, environmentDeclaredTest: true }), true),
  );
  assert.throws(
    () => assertTestExecutionAllowed(config({ testExecutionAuthorized: true }), true),
    BloqueioLaboratorio,
  );
});

test('Access Token da aplicação própria é exigido e resposta de produção é recusada', () => {
  assert.throws(() => assertApplicationAccessToken('', 'aplicação'), BloqueioLaboratorio);
  assert.equal(assertApplicationAccessToken('APP_USR-teste', 'aplicação'), 'APP_USR-teste');
  assert.throws(() => assertResponseIsNotProduction({ live_mode: true }), BloqueioLaboratorio);
  assert.throws(
    () => assertResponseIsNotProduction({ transactions: { payments: [{ live_mode: true }] } }),
    BloqueioLaboratorio,
  );
  assert.doesNotThrow(() => assertResponseIsNotProduction({ live_mode: false }));
  assert.doesNotThrow(() => assertResponseIsNotProduction({ id: 'ORDTST01' }));
});

test('credenciais de aplicações distintas precisam ser diferentes', () => {
  assert.throws(() => assertDistinctApplicationTokens('mesmo-token', 'mesmo-token'));
  assert.doesNotThrow(() => assertDistinctApplicationTokens('token-a', 'token-b'));
  assert.doesNotThrow(() => assertDistinctApplicationTokens('token-a', ''));
});

test('descarta token OAuth que não seja de teste', () => {
  assert.throws(() => assertTestTokenResponse({ live_mode: true, access_token: 'APP_USR-producao' }), BloqueioLaboratorio);
  assert.throws(() => assertTestTokenResponse({ access_token: 'APP_USR-sem-modo' }), BloqueioLaboratorio);
  assert.doesNotThrow(() => assertTestTokenResponse({ live_mode: false, access_token: 'TEST-token' }));
});

test('limita valor de teste e bloqueia comissão', () => {
  assert.equal(assertTestAmount(5), 5);
  assert.throws(() => assertTestAmount(21), BloqueioLaboratorio);
  assert.throws(() => assertNoMarketplaceFee({ marketplace_fee: 1 }), BloqueioLaboratorio);
  assert.throws(() => assertRefundConfirmed(false), BloqueioLaboratorio);
});

test('preferência sem e-mail omite o pagador e não envia comissão', () => {
  const payload = buildPreferencePayload({ payer: { kind: 'sem-email' } });
  assert.equal('payer' in payload, false);
  assert.equal('marketplace_fee' in payload, false);
  assert.match(String(payload.external_reference), /^recebe_poc_pref_/);
});

test('preferência pode excluir boleto e definir validade', () => {
  const payload = buildPreferencePayload({
    payer: { kind: 'sem-email' },
    excludeBoleto: true,
    expiresInMinutes: 30,
    now: new Date('2026-12-22T12:00:00-03:00'),
  });
  assert.equal(payload.expires, true);
  assert.ok(payload.expiration_date_to);
  assert.deepEqual(payload.payment_methods, { excluded_payment_types: [{ id: 'ticket' }] });
});

test('order sem e-mail omite o pagador para observar a resposta da API', () => {
  const payload = buildOrderPayload({ payer: { kind: 'sem-email' } });
  assert.equal('payer' in payload, false);
  assert.equal('marketplace_fee' in payload, false);
  assert.equal(payload.type, 'online');
  assert.equal(payload.processing_mode, 'manual');
});

test('cenário de e-mail diferente usa somente o e-mail informado', () => {
  const payload = buildPreferencePayload({
    payer: { kind: 'email-diferente-do-cadastro', email: 'comprador.teste@example.com' },
  });
  assert.deepEqual(payload.payer, { email: 'comprador.teste@example.com' });
});

test('resumo financeiro destaca recebedor, taxas, líquido e liberação', () => {
  const summary = extractFinancialSummary({
    id: 10,
    status: 'approved',
    collector_id: 99,
    transaction_amount: 5,
    money_release_date: '2026-12-23T00:00:00.000-03:00',
    transaction_details: { net_received_amount: 4.8 },
    fee_details: [{ type: 'mercadopago_fee', amount: 0.2, fee_payer: 'collector' }],
    payer: { email: 'x@example.com' },
  });
  assert.equal(summary.collector_id, 99);
  assert.equal(summary.net_received_amount, 4.8);
  assert.equal(summary.money_release_date, '2026-12-23T00:00:00.000-03:00');
  assert.equal(summary.payer_email_present, true);
  assert.equal('payer' in summary, false);
});

test('remove tokens da saída', () => {
  const output = sanitize({
    access_token: 'APP_USR-1234567890abcdef',
    refresh_token: 'TG-1234567890abcdef',
    nested: { message: 'falha com APP_USR-1234567890abcdef' },
    id: 'pref-1',
  }) as Record<string, unknown>;
  assert.notEqual(output.access_token, 'APP_USR-1234567890abcdef');
  assert.notEqual(output.refresh_token, 'TG-1234567890abcdef');
  assert.equal((output.nested as Record<string, unknown>).message, 'falha com [token removido]');
  assert.equal(output.id, 'pref-1');
});

test('PKCE usa S256', () => {
  const { verifier, challenge } = createPkce();
  assert.ok(verifier.length >= 43 && verifier.length <= 128);
  assert.match(verifier, /^[A-Za-z0-9._~-]+$/);
  assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'));
});

test('PKCE reproduz o vetor da RFC 7636', () => {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  assert.equal(challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('URL de autorização envia challenge S256 e a troca envia o verifier correspondente', () => {
  const hadPending = fs.existsSync(pendingPath());
  const previous = hadPending ? fs.readFileSync(pendingPath()) : null;
  try {
    const poc = config({
      clientId: '123456',
      clientSecret: 'segredo-local-de-teste',
      redirectUri: 'https://exemplo-laboratorio.ngrok-free.dev/oauth/callback',
    });
    const url = new URL(buildAuthorizationUrl(poc, 'vendedor', { pkce: true }));
    assert.equal(url.origin + url.pathname, 'https://auth.mercadopago.com.br/authorization');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.equal(url.searchParams.get('platform_id'), 'mp');
    assert.equal(url.searchParams.get('redirect_uri'), poc.redirectUri);
    assert.ok(url.searchParams.get('state'));
    assert.equal(url.searchParams.has('code_verifier'), false);
    assert.equal(url.searchParams.has('client_secret'), false);

    const pending = JSON.parse(fs.readFileSync(pendingPath(), 'utf8')) as {
      code_verifier: string;
      state: string;
    };
    const expectedChallenge = crypto.createHash('sha256').update(pending.code_verifier).digest('base64url');
    assert.equal(url.searchParams.get('code_challenge'), expectedChallenge);
    assert.equal(url.searchParams.get('state'), pending.state);
    assert.equal(fs.statSync(pendingPath()).mode & 0o777, 0o600);

    const body = tokenRequestBody(poc, {
      grant_type: 'authorization_code',
      code: 'codigo-de-teste',
      redirect_uri: poc.redirectUri,
      code_verifier: pending.code_verifier,
    });
    assert.equal(body.code_verifier, pending.code_verifier);
    assert.equal(body.test_token, true);
    assert.equal(body.grant_type, 'authorization_code');
    assert.equal(body.redirect_uri, poc.redirectUri);
  } finally {
    if (previous) fs.writeFileSync(pendingPath(), previous, { mode: 0o600 });
    else if (fs.existsSync(pendingPath())) fs.unlinkSync(pendingPath());
  }
});

test('valida assinatura de webhook com o segredo da aplicação do laboratório', () => {
  const secret = 'segredo-de-teste';
  const manifest = buildSignatureManifest({ dataId: 'ORD01ABC', requestId: 'req-1', ts: '1700000000' });
  assert.equal(manifest, 'id:ord01abc;request-id:req-1;ts:1700000000;');
  const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  assert.equal(
    verifyWebhookSignature({
      secret,
      signatureHeader: `ts=1700000000,v1=${v1}`,
      requestId: 'req-1',
      dataId: 'ORD01ABC',
    }),
    true,
  );
  assert.equal(
    verifyWebhookSignature({
      secret: 'outro-segredo',
      signatureHeader: `ts=1700000000,v1=${v1}`,
      requestId: 'req-1',
      dataId: 'ORD01ABC',
    }),
    false,
  );
});

test('catálogo mantém OAuth no MVP e credenciais próprias somente como histórico', () => {
  const ids = new Set(SPIKES.map((spike) => spike.id));
  for (let i = 1; i <= 16; i += 1) assert.ok(ids.has(`CP${i}`), `CP${i}`);
  for (let i = 1; i <= 8; i += 1) assert.ok(ids.has(`OA${i}`), `OA${i}`);
  for (let i = 1; i <= 6; i += 1) assert.ok(ids.has(`CR${i}`), `CR${i}`);
  assert.ok(SPIKES.filter((spike) => spike.grupo === 'OAuth').every((spike) => spike.etapa === 'mvp'));
  assert.ok(
    SPIKES.filter((spike) => spike.grupo === 'Credenciais próprias').every((spike) => spike.etapa === 'historico'),
  );
});

test('URL de redirecionamento recusa staging, produção, billing e endereço sem HTTPS', () => {
  assert.equal(
    assertRedirectUri('https://exemplo-laboratorio.ngrok-free.dev/oauth/callback'),
    'https://exemplo-laboratorio.ngrok-free.dev/oauth/callback',
  );
  assert.throws(() => assertRedirectUri('http://exemplo-laboratorio.ngrok-free.dev/oauth/callback'), BloqueioLaboratorio);
  assert.throws(
    () => assertRedirectUri('https://backend-staging-334260f3.up.railway.app/oauth/callback'),
    BloqueioLaboratorio,
  );
  assert.throws(() => assertRedirectUri('https://api.petmi.app/oauth/callback'), BloqueioLaboratorio);
  assert.throws(() => assertRedirectUri('https://hub-staging.petmi.app/oauth/callback'), BloqueioLaboratorio);
  assert.throws(
    () => assertRedirectUri('https://exemplo-laboratorio.ngrok-free.dev/api/public/mercadopago/webhook'),
    BloqueioLaboratorio,
  );
  assert.throws(
    () => assertWebhookUrl('https://backend-staging-334260f3.up.railway.app/webhooks/mercadopago'),
    BloqueioLaboratorio,
  );
  assert.equal(
    assertWebhookUrl('https://exemplo-laboratorio.ngrok-free.dev/webhooks/mercadopago'),
    'https://exemplo-laboratorio.ngrok-free.dev/webhooks/mercadopago',
  );
});

test('conta de teste é exigida antes de liberar operação', () => {
  const testAccount = { id: 123, site_id: 'MLB', nickname: 'TESTUSER123', tags: ['test_user'] };
  assert.equal(
    assertTestAccountIdentity(testAccount, { expectedUserId: '123', tokenUserId: 123, label: 'token OAuth' }),
    '123',
  );
  assert.throws(
    () => assertTestAccountIdentity({ id: 456, site_id: 'MLB', nickname: 'LOJA', tags: ['normal'] }, { label: 'token OAuth' }),
    /não foi identificada como conta de teste/,
  );
  assert.throws(
    () => assertTestAccountIdentity({ ...testAccount, live_mode: true }, { label: 'token OAuth' }),
    /live_mode=true/,
  );
  assert.throws(
    () => assertTestAccountIdentity(testAccount, { expectedUserId: '999', label: 'token OAuth' }),
    /difere do User ID esperado/,
  );
  assert.throws(
    () => assertTestAccountIdentity(testAccount, { tokenUserId: 777, label: 'token OAuth' }),
    /difere da conta/,
  );
  assert.throws(
    () => assertTestAccountIdentity({ ...testAccount, site_id: 'MLA' }, { label: 'token OAuth' }),
    /MLB/,
  );
  assert.throws(
    () => assertTestAccountIdentity(testAccount, { forbiddenUserId: '123', label: 'segunda autorização' }),
    /mesma conta/,
  );
});

test('URL de autorização não pode ser gerada sem PKCE e solicita acesso offline', () => {
  const poc = config({
    clientId: '123456',
    redirectUri: 'https://exemplo-laboratorio.ngrok-free.dev/oauth/callback',
  });
  assert.throws(() => buildAuthorizationUrl(poc, 'vendedor', { pkce: false }), /PKCE/);
  const hadPending = fs.existsSync(pendingPath());
  const previous = hadPending ? fs.readFileSync(pendingPath()) : null;
  try {
    const url = new URL(buildAuthorizationUrl(poc, 'vendedor', { pkce: true }));
    assert.equal(url.searchParams.get('scope'), 'offline_access read write');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  } finally {
    if (previous) fs.writeFileSync(pendingPath(), previous, { mode: 0o600 });
    else if (fs.existsSync(pendingPath())) fs.unlinkSync(pendingPath());
  }
});

test('troca do código exige o verifier do PKCE, salvo no teste negativo', () => {
  const poc = config({
    clientId: '123456',
    clientSecret: 'segredo-local-de-teste',
    redirectUri: 'https://exemplo-laboratorio.ngrok-free.dev/oauth/callback',
  });
  assert.throws(
    () =>
      tokenRequestBody(poc, {
        grant_type: 'authorization_code',
        code: 'codigo-de-teste',
        redirect_uri: poc.redirectUri,
      }),
    /code_verifier/,
  );
  const negative = tokenRequestBody(poc, {
    grant_type: 'authorization_code',
    code: 'codigo-de-teste',
    redirect_uri: poc.redirectUri,
    omitVerifierForNegativeTest: true,
  });
  assert.equal('code_verifier' in negative, false);
  assert.equal(negative.test_token, true);
});

test('token OAuth não é gravado sem confirmação prévia da conta de teste', () => {
  assert.throws(
    () => persistTokenResponse('vendedor', { access_token: 'TEST-token-local', live_mode: false }, ''),
    /confirmação prévia/,
  );
});

test('comandos de cobrança não usam credenciais próprias e exigem OAuth salvo', () => {
  const envExists = fs.existsSync(new URL('../.env', import.meta.url));
  const run = (args: string[]) =>
    spawnSync(process.execPath, ['--experimental-strip-types', 'src/cli.ts', ...args], {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
    });
  const historical = run(['order:criar', '--credenciais-proprias']);
  assert.notEqual(historical.status, 0);
  assert.match(historical.stderr, /documentação histórica/);

  if (!envExists) {
    const oauth = run(['order:criar', '--executar']);
    assert.notEqual(oauth.status, 0);
    assert.match(oauth.stderr, /Ambiente de teste não confirmado|token OAuth/);
  }
});

test('webhook sem segredo configurado não é aceito', () => {
  assert.equal(
    verifyWebhookSignature({
      secret: '',
      signatureHeader: 'ts=1700000000,v1=abc',
      requestId: 'req-1',
      dataId: 'ORD01ABC',
    }),
    false,
  );
});
