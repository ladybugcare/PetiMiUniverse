/**
 * Cofre de certificados sintéticos (ADR-F03) — Fatia 4 isolada.
 *
 * RESTRIÇÕES:
 * - Nenhum certificado real (A1) é aceito ou persistido nesta fase.
 * - Apenas material sintético autoassinado gerado em memória para testes.
 * - Envelope AES-256-GCM com nonce exclusivo + AAD canônico de `@petimi/fiscal-contracts`.
 */

import { createCipheriv, createDecipheriv, generateKeyPairSync, randomBytes, createHash } from 'node:crypto';
import {
  buildCertificateEnvelopeAad,
  canTransitionCertificateStatus,
  checkCertificatePurposeIsolation,
  type CertificateOwnerKind,
  type CertificatePurpose,
  type CertificateSecretType,
  type CertificateVaultStatus,
} from '@petimi/fiscal-contracts';

export const CRYPTO_VERSION_V1 = 'v1_aes_256_gcm_envelope' as const;

export type SyntheticCertificateMaterial = {
  subjectCn: string;
  subjectDocument: string;
  serialNumber: string;
  thumbprintSha256: string;
  validFromIso: string;
  validUntilIso: string;
  /** PEM público — seguro para metadados. */
  publicKeyPem: string;
  /** Material privado sintético — NUNCA deve ir para logs/UI; apenas envelope cifrado. */
  privateKeyPem: string;
};

export type CertificateEnvelopeBlob = {
  cryptoVersion: typeof CRYPTO_VERSION_V1;
  kekKeyId: string;
  nonceB64: string;
  authTagB64: string;
  ciphertextB64: string;
  aad: string;
};

export type CertificateVaultRecord = {
  vaultId: string;
  tenantId: string;
  ownerKind: CertificateOwnerKind;
  ownerId: string;
  purpose: CertificatePurpose;
  environment: 'homologation' | 'clinical';
  secretType: CertificateSecretType;
  status: CertificateVaultStatus;
  subjectCn: string;
  maskedDocument: string;
  serialNumber: string;
  thumbprintSha256: string;
  validFromIso: string;
  validUntilIso: string;
  envelope: CertificateEnvelopeBlob | null;
};

function maskDocument(doc: string): string {
  const digits = doc.replace(/\D+/g, '');
  if (digits.length < 5) return '***';
  return `${digits.slice(0, 3)}***${digits.slice(-2)}`;
}

/**
 * Gera certificado sintético autoassinado (par RSA) exclusivamente para testes/CI.
 * Não é ICP-Brasil e não deve ser usado contra SEFAZ/SEFIN reais.
 */
export function generateSyntheticCertificate(opts: {
  subjectCn: string;
  subjectDocument: string;
  validDays?: number;
}): SyntheticCertificateMaterial {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const now = Date.now();
  const validDays = opts.validDays ?? 30;
  const thumbprintSha256 = createHash('sha256').update(publicKey).digest('hex');
  return {
    subjectCn: opts.subjectCn,
    subjectDocument: opts.subjectDocument.replace(/\D+/g, ''),
    serialNumber: randomBytes(8).toString('hex'),
    thumbprintSha256,
    validFromIso: new Date(now).toISOString(),
    validUntilIso: new Date(now + validDays * 24 * 60 * 60 * 1000).toISOString(),
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
  };
}

/**
 * Envelope encryption AES-256-GCM com nonce exclusivo de 96 bits e AAD canônico.
 * A KEK de desenvolvimento é fornecida pelo caller (nunca hardcoded em produção).
 */
export function sealSecretWithEnvelope(opts: {
  plaintext: Buffer;
  kek: Buffer;
  kekKeyId: string;
  aadInput: Parameters<typeof buildCertificateEnvelopeAad>[0];
}): CertificateEnvelopeBlob {
  if (opts.kek.length !== 32) {
    throw new Error('KEK de desenvolvimento deve ter 32 bytes (AES-256)');
  }
  const aad = buildCertificateEnvelopeAad({
    ...opts.aadInput,
    cryptoVersion: CRYPTO_VERSION_V1,
  });
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', opts.kek, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(opts.plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    cryptoVersion: CRYPTO_VERSION_V1,
    kekKeyId: opts.kekKeyId,
    nonceB64: nonce.toString('base64'),
    authTagB64: authTag.toString('base64'),
    ciphertextB64: ciphertext.toString('base64'),
    aad,
  };
}

export function openSecretEnvelope(opts: {
  envelope: CertificateEnvelopeBlob;
  kek: Buffer;
  expectedAad: string;
}): Buffer {
  if (opts.envelope.cryptoVersion !== CRYPTO_VERSION_V1) {
    throw new Error(`crypto_version não suportada: ${opts.envelope.cryptoVersion}`);
  }
  if (opts.envelope.aad !== opts.expectedAad) {
    throw new Error('AAD do envelope diverge do esperado (possível troca de contexto)');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    opts.kek,
    Buffer.from(opts.envelope.nonceB64, 'base64'),
  );
  decipher.setAAD(Buffer.from(opts.envelope.aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(opts.envelope.authTagB64, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(opts.envelope.ciphertextB64, 'base64')),
    decipher.final(),
  ]);
}

/**
 * Monta registro de cofre a partir de material sintético.
 * Rejeita qualquer tentativa de purpose de produção nesta fase.
 */
export function createSyntheticVaultRecord(opts: {
  vaultId: string;
  tenantId: string;
  ownerKind: CertificateOwnerKind;
  ownerId: string;
  purpose: CertificatePurpose;
  environment: 'homologation' | 'clinical';
  secretType: CertificateSecretType;
  material: SyntheticCertificateMaterial;
  kek: Buffer;
  kekKeyId: string;
}): CertificateVaultRecord {
  if (opts.purpose === 'fiscal_emission_prod' || opts.environment === ('production' as never)) {
    throw new Error('Custódia de certificado de produção bloqueada nesta fase (ADR-F03).');
  }
  const isolation = checkCertificatePurposeIsolation({
    storedOwnerKind: opts.ownerKind,
    storedPurpose: opts.purpose,
    storedEnvironment: opts.environment,
    requestedOwnerKind: opts.ownerKind,
    requestedPurpose: opts.purpose,
    requestedEnvironment: opts.environment,
  });
  if (!isolation.allowed) {
    throw new Error(isolation.reason ?? 'Isolamento de finalidade violado');
  }

  const envelope = sealSecretWithEnvelope({
    plaintext: Buffer.from(opts.material.privateKeyPem, 'utf8'),
    kek: opts.kek,
    kekKeyId: opts.kekKeyId,
    aadInput: {
      tenantId: opts.tenantId,
      ownerKind: opts.ownerKind,
      ownerId: opts.ownerId,
      purpose: opts.purpose,
      environment: opts.environment,
      secretType: opts.secretType,
      cryptoVersion: CRYPTO_VERSION_V1,
    },
  });

  return {
    vaultId: opts.vaultId,
    tenantId: opts.tenantId,
    ownerKind: opts.ownerKind,
    ownerId: opts.ownerId,
    purpose: opts.purpose,
    environment: opts.environment,
    secretType: opts.secretType,
    status: 'pending_validation',
    subjectCn: opts.material.subjectCn,
    maskedDocument: maskDocument(opts.material.subjectDocument),
    serialNumber: opts.material.serialNumber,
    thumbprintSha256: opts.material.thumbprintSha256,
    validFromIso: opts.material.validFromIso,
    validUntilIso: opts.material.validUntilIso,
    envelope,
  };
}

export function transitionVaultStatus(
  from: CertificateVaultStatus,
  to: CertificateVaultStatus,
): CertificateVaultStatus {
  if (!canTransitionCertificateStatus(from, to)) {
    throw new Error(`Transição de certificado inválida: ${from} → ${to}`);
  }
  return to;
}

/** Wipe do blob sensível na exclusão lógica (crypto-shredding no banco primário). */
export function logicallyDeleteVaultRecord(record: CertificateVaultRecord): CertificateVaultRecord {
  const status = transitionVaultStatus(record.status, 'logically_deleted');
  return { ...record, status, envelope: null };
}
