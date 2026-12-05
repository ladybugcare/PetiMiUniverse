/**
 * Interface provider-agnostic de KEK (ADR-F03).
 *
 * Implementações futuras: AWS KMS, GCP Cloud KMS, secret Railway.
 * Nesta fase: apenas InMemoryKekProvider para material sintético.
 * Nenhum certificado real é aceito pelo vault.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export type WrappedDek = {
  kekKeyId: string;
  ciphertextB64: string;
};

/**
 * Contrato estável — wrap/unwrap/rotate de DEKs.
 * A KEK nunca é exposta a rotas HTTP/UI.
 */
export type KekProvider = {
  readonly providerId: string;
  wrapDek(dek: Buffer, kekKeyId?: string): Promise<WrappedDek>;
  unwrapDek(wrapped: WrappedDek): Promise<Buffer>;
  /** Re-envelope: unwrap com fromKeyId e wrap com toKeyId. */
  rotate(wrapped: WrappedDek, toKeyId: string): Promise<WrappedDek>;
};

/**
 * KEK em memória para testes/CI com certificados sintéticos.
 * NÃO usar com material real.
 */
export function createInMemoryKekProvider(opts?: {
  keys?: Record<string, Buffer>;
  defaultKeyId?: string;
}): KekProvider {
  const keys = new Map<string, Buffer>();
  const seed = opts?.keys ?? {};
  for (const [id, buf] of Object.entries(seed)) {
    if (buf.length !== 32) {
      throw new Error(`KEK sintética ${id} deve ter 32 bytes`);
    }
    keys.set(id, Buffer.from(buf));
  }
  const defaultKeyId = opts?.defaultKeyId ?? 'synthetic-dev-kek-v1';
  if (!keys.has(defaultKeyId)) {
    keys.set(defaultKeyId, randomBytes(32));
  }

  function resolveKey(kekKeyId: string): Buffer {
    const k = keys.get(kekKeyId);
    if (!k) throw new Error(`kek_key_id desconhecido: ${kekKeyId}`);
    return k;
  }

  const provider: KekProvider = {
    providerId: 'in_memory_synthetic',
    async wrapDek(dek: Buffer, kekKeyId?: string): Promise<WrappedDek> {
      const id = kekKeyId ?? defaultKeyId;
      const kek = resolveKey(id);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', kek, iv);
      const ct = Buffer.concat([cipher.update(dek), cipher.final()]);
      const tag = cipher.getAuthTag();
      return {
        kekKeyId: id,
        ciphertextB64: Buffer.concat([iv, tag, ct]).toString('base64'),
      };
    },
    async unwrapDek(wrapped: WrappedDek): Promise<Buffer> {
      const kek = resolveKey(wrapped.kekKeyId);
      const raw = Buffer.from(wrapped.ciphertextB64, 'base64');
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const ct = raw.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', kek, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]);
    },
    async rotate(wrapped: WrappedDek, toKeyId: string): Promise<WrappedDek> {
      const dek = await provider.unwrapDek(wrapped);
      return provider.wrapDek(dek, toKeyId);
    },
  };

  return provider;
}
