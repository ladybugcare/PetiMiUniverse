import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OUT_DIR } from './config.ts';
import { sanitize } from './sanitize.ts';

export interface StoredOAuthToken {
  alias: string;
  access_token: string;
  refresh_token?: string;
  public_key?: string;
  live_mode: boolean;
  user_id?: number | string;
  scope?: string;
  expires_in?: number;
  obtained_at: string;
  /** Conta confirmada como conta de teste por GET /users/me antes de o token ser salvo. */
  test_account_verified?: boolean;
  verified_account_id?: string;
}

export interface PendingOAuth {
  alias: string;
  state: string;
  code_verifier: string;
  redirect_uri: string;
  created_at: string;
}

function ensureOut(): void {
  fs.mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });
}

function writePrivate(file: string, data: unknown): void {
  ensureOut();
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function readJson<T>(file: string): T | null {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

function safeAlias(alias: string): string {
  if (!/^[a-z0-9_-]{1,32}$/i.test(alias)) {
    throw new Error('Alias inválido. Use letras, números, hífen ou sublinhado.');
  }
  return alias;
}

export function tokenPath(alias: string): string {
  return path.join(OUT_DIR, `oauth-${safeAlias(alias)}.json`);
}

export function saveToken(token: StoredOAuthToken): void {
  writePrivate(tokenPath(token.alias), token);
}

export function loadToken(alias: string): StoredOAuthToken | null {
  return readJson<StoredOAuthToken>(tokenPath(alias));
}

export function pendingPath(): string {
  return path.join(OUT_DIR, 'oauth-pendente.json');
}

export function savePending(pending: PendingOAuth): void {
  writePrivate(pendingPath(), pending);
}

export function loadPending(): PendingOAuth | null {
  return readJson<PendingOAuth>(pendingPath());
}

export function clearPending(): void {
  if (fs.existsSync(pendingPath())) fs.unlinkSync(pendingPath());
}

export function saveEvidence(name: string, data: unknown): string {
  ensureOut();
  const dir = path.join(OUT_DIR, 'evidencias');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeName = name.replace(/[^a-z0-9_-]/gi, '-');
  const file = path.join(dir, `${stamp}-${safeName}.json`);
  fs.writeFileSync(file, `${JSON.stringify(sanitize(data), null, 2)}\n`, { mode: 0o600 });
  return path.relative(process.cwd(), file);
}

function tokenFingerprint(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function blockedCredentialsPath(): string {
  return path.join(OUT_DIR, 'credenciais-bloqueadas.json');
}

export function blockCredentialAfterProductionResponse(token: string): void {
  const current = readJson<{ fingerprints: string[] }>(blockedCredentialsPath()) ?? { fingerprints: [] };
  const fingerprint = tokenFingerprint(token);
  if (!current.fingerprints.includes(fingerprint)) current.fingerprints.push(fingerprint);
  writePrivate(blockedCredentialsPath(), current);
}

export function assertCredentialNotBlocked(token: string | undefined): void {
  if (!token) return;
  const current = readJson<{ fingerprints: string[] }>(blockedCredentialsPath());
  if (current?.fingerprints.includes(tokenFingerprint(token))) {
    throw new Error(
      '[BLOQUEIO DO LABORATÓRIO] Esta credencial retornou live_mode=true em uma chamada anterior e está bloqueada. Substitua-a por uma credencial copiada da aba Teste.',
    );
  }
}

export function assertDistinctApplicationTokens(first: string, second: string): void {
  if (first && second && first === second) {
    throw new Error(
      '[BLOQUEIO DO LABORATÓRIO] As duas aplicações estão configuradas com o mesmo Access Token. O teste de isolamento exige credenciais distintas.',
    );
  }
}

export function appendWebhook(record: unknown): void {
  ensureOut();
  const file = path.join(OUT_DIR, 'webhooks.jsonl');
  fs.appendFileSync(file, `${JSON.stringify(sanitize(record))}\n`, { mode: 0o600 });
}
