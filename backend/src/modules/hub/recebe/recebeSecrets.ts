import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';

export const RECEBE_CRYPTO_VERSION = 'v1_aes_256_gcm_envelope' as const;

function getKek(): { key: Buffer; keyId: string } {
  const raw = process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK || '';
  const keyId = process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK_ID || 'local-v1';
  if (!raw || raw.length < 32) {
    throw new Error(
      'HUB_TUTOR_PAYMENT_SECRETS_KEK ausente ou curta demais (mín. 32 chars). Credenciais Recebe não podem ser gravadas.',
    );
  }
  const key = createHash('sha256').update(raw, 'utf8').digest();
  return { key, keyId };
}

export function buildRecebeSecretAad(opts: {
  clinicId: string;
  configVersionId: string;
  provider: string;
  purpose?: string;
}): string {
  const parts = [
    RECEBE_CRYPTO_VERSION,
    opts.clinicId.trim().toLowerCase(),
    opts.provider.trim().toLowerCase(),
    opts.configVersionId.trim().toLowerCase(),
    opts.purpose || 'api_key',
  ];
  for (const p of parts) {
    if (!p || p.includes('|')) throw new Error('AAD inválido para segredo Recebe');
  }
  return parts.join('|');
}

export type EncryptedSecretBlob = {
  crypto_version: typeof RECEBE_CRYPTO_VERSION;
  kek_key_id: string;
  nonce_b64: string;
  auth_tag_b64: string;
  ciphertext_b64: string;
  aad: string;
  api_key_last4: string;
};

export function encryptRecebeSecret(opts: {
  plaintext: string;
  clinicId: string;
  configVersionId: string;
  provider: string;
  purpose: string;
}): EncryptedSecretBlob {
  const plaintext = opts.plaintext.trim();
  if (!plaintext) throw new Error('Segredo Recebe vazio');
  const { key, keyId } = getKek();
  const aad = buildRecebeSecretAad({
    clinicId: opts.clinicId,
    configVersionId: opts.configVersionId,
    provider: opts.provider,
    purpose: opts.purpose,
  });
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    crypto_version: RECEBE_CRYPTO_VERSION,
    kek_key_id: keyId,
    nonce_b64: nonce.toString('base64'),
    auth_tag_b64: authTag.toString('base64'),
    ciphertext_b64: ciphertext.toString('base64'),
    aad,
    api_key_last4: plaintext.slice(-4),
  };
}

export function encryptApiKey(opts: {
  apiKey: string;
  clinicId: string;
  configVersionId: string;
  provider: string;
}): EncryptedSecretBlob {
  const plaintext = opts.apiKey.trim();
  if (!plaintext.startsWith('inchk_')) {
    throw new Error('API Key InfinitePay inválida (esperado prefixo inchk_)');
  }
  return encryptRecebeSecret({
    plaintext,
    clinicId: opts.clinicId,
    configVersionId: opts.configVersionId,
    provider: opts.provider,
    purpose: 'api_key',
  });
}

export function decryptRecebeSecret(blob: {
  kek_key_id: string;
  nonce_b64: string;
  auth_tag_b64: string;
  ciphertext_b64: string;
  aad: string;
}): string {
  return decryptApiKey(blob);
}

export function decryptApiKey(blob: {
  kek_key_id: string;
  nonce_b64: string;
  auth_tag_b64: string;
  ciphertext_b64: string;
  aad: string;
}): string {
  const { key, keyId } = getKek();
  if (blob.kek_key_id !== keyId) {
    // Ainda tenta com KEK atual; rotação multi-KEK fica para P2 com mapa de keys.
    console.warn('[recebe] kek_key_id diverge do atual; tentando KEK corrente');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(blob.nonce_b64, 'base64'),
  );
  decipher.setAAD(Buffer.from(blob.aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(blob.auth_tag_b64, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext_b64, 'base64')),
    decipher.final(),
  ]);
  return plain.toString('utf8');
}

export function maskApiKeyLast4(last4: string | null | undefined): string | null {
  if (!last4) return null;
  return `inchk_…${last4}`;
}
