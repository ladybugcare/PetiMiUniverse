/**
 * Artefatos fiscais efêmeros de homologação (conteúdo inline base64, imutável).
 * Pedido, identidade, lease e resultado de transmissão ficam nas RPCs da migration 206
 * (ver fiscalIssueOrchestrator / fiscalRpc).
 */

import { createHash } from 'node:crypto';
import { supabaseAdmin } from '../../../config/supabase';

const INLINE_B64_PREFIX = 'ephemeral:inline-b64:';

export async function saveEphemeralArtifact(opts: {
  clinicId: string;
  documentId: string;
  /** DPS assinada e eventos só entram pelas RPCs (hub_fiscal_attach_signed_dps / register_document_event). */
  kind: 'authorized_xml' | 'aux_pdf';
  content: string | Uint8Array;
}) {
  const sha =
    typeof opts.content === 'string'
      ? createHash('sha256').update(opts.content, 'utf8').digest('hex')
      : createHash('sha256').update(opts.content).digest('hex');
  const b64 =
    typeof opts.content === 'string'
      ? Buffer.from(opts.content, 'utf8').toString('base64')
      : Buffer.from(opts.content).toString('base64');

  // Imutabilidade: authorized_xml nunca é sobrescrito.
  if (opts.kind === 'authorized_xml') {
    const { data: existing } = await supabaseAdmin
      .from('fiscal_document_artifacts')
      .select('id, sha256_hex')
      .eq('clinic_id', opts.clinicId)
      .eq('document_id', opts.documentId)
      .eq('artifact_kind', opts.kind)
      .maybeSingle();
    if (existing?.id) {
      if (existing.sha256_hex && existing.sha256_hex !== sha) {
        throw new Error(
          `Artefato ${opts.kind} já persistido e diverge (imutabilidade). Não sobrescrever.`,
        );
      }
      return { sha256_hex: String(existing.sha256_hex ?? sha), content_base64: b64, skipped: true };
    }
  }

  const { error } = await supabaseAdmin.from('fiscal_document_artifacts').insert({
    clinic_id: opts.clinicId,
    document_id: opts.documentId,
    artifact_kind: opts.kind,
    storage_bucket: 'hub-fiscal-documents',
    storage_path: `${INLINE_B64_PREFIX}${b64}`,
    sha256_hex: sha,
    retention_policy_code: 'homolog_ephemeral',
    retention_years: 1,
  });
  if (error) throw new Error(error.message);
  return { sha256_hex: sha, content_base64: b64, skipped: false };
}

export function decodeInlineArtifactPath(storagePath: string): Buffer | null {
  if (!storagePath.startsWith(INLINE_B64_PREFIX)) return null;
  return Buffer.from(storagePath.slice(INLINE_B64_PREFIX.length), 'base64');
}
