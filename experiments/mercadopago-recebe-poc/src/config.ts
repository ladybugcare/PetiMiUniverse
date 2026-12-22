import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const POC_ROOT = path.resolve(here, '..');
export const OUT_DIR = path.join(POC_ROOT, 'out');
export const ENV_FILE = path.join(POC_ROOT, '.env');

const PREFIX = 'HUB_RECEBE_MP_POC_';

/** Variáveis do billing SaaS. O laboratório recusa usá-las. */
export const BILLING_VARIABLES = [
  'MERCADOPAGO_ACCESS_TOKEN',
  'MERCADOPAGO_WEBHOOK_SECRET',
  'HUB_MP_PROVIDER_ENV',
  'HUB_MP_HOMOLOG_PAYER_EMAIL',
] as const;

export interface PocConfig {
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  redirectUri: string;
  webhookUrl: string;
  port: number;
  testExecutionAuthorized: boolean;
  sellerUserId: string;
  buyerTestEmail: string;
  billingVariablesPresentInEnvFile: string[];
  /** Access Token de teste da aplicação própria usada como estabelecimento. */
  accessToken: string;
  /** Access Token de teste de uma segunda aplicação, para isolamento. */
  accessToken2: string;
  /** Número da aplicação própria, para conferir application_id. */
  applicationId: string;
  /** Confirmação de que as credenciais foram copiadas do ambiente Teste. */
  environmentDeclaredTest: boolean;
  webhookSecret2: string;
}

export function parseEnvFile(content: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

/**
 * Lê somente o .env do laboratório. Não carrega arquivos .env do backend,
 * de staging ou de produção.
 */
export function loadConfig(envFile = ENV_FILE): PocConfig {
  const fileValues = fs.existsSync(envFile)
    ? parseEnvFile(fs.readFileSync(envFile, 'utf8'))
    : {};

  const get = (name: string): string => (fileValues[`${PREFIX}${name}`] ?? '').trim();
  const port = Number(get('PORT') || '8787');

  return {
    clientId: get('CLIENT_ID'),
    clientSecret: get('CLIENT_SECRET'),
    webhookSecret: get('WEBHOOK_SECRET'),
    redirectUri: get('REDIRECT_URI'),
    webhookUrl: get('WEBHOOK_URL'),
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 8787,
    testExecutionAuthorized: get('EXECUCAO_TESTE') === 'autorizada',
    sellerUserId: get('SELLER_USER_ID'),
    buyerTestEmail: get('BUYER_TEST_EMAIL'),
    billingVariablesPresentInEnvFile: BILLING_VARIABLES.filter((name) =>
      Object.prototype.hasOwnProperty.call(fileValues, name),
    ),
    accessToken: get('ACCESS_TOKEN'),
    accessToken2: get('ACCESS_TOKEN_2'),
    applicationId: get('APPLICATION_ID'),
    environmentDeclaredTest: get('AMBIENTE') === 'teste',
    webhookSecret2: get('WEBHOOK_SECRET_2'),
  };
}
