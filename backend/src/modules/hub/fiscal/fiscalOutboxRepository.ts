/**
 * Outbox PostgreSQL + reserva atômica de identidade (RPCs 200).
 * Protocolo: identidade + documento prepared + job BEFORE qualquer HTTP.
 */

import { createHash } from 'node:crypto';
import { supabaseAdmin } from '../../../config/supabase';

export type ReserveIdentityInput = {
  clinicId: string;
  obligationId: string;
  snapshotId: string;
  fiscalEmitterId: string;
  environment: 'homologation';
  model: 'nfse' | 'nfce';
  serie: string;
  documentNumber: string;
  payloadHash: string;
  operationFingerprint: string;
  dpsId45?: string | null;
  dpsId42?: string | null;
};

export type ReserveIdentityResult = {
  document_id: string;
  outbox_job_id: string;
  idempotency_key: string;
  fencing_token: number;
  identity_reserved_before_http: true;
  environment: string;
};

export function hashPayload(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export async function reserveIdentityAndEnqueue(
  input: ReserveIdentityInput,
): Promise<ReserveIdentityResult> {
  if (input.environment !== 'homologation') {
    throw new Error('Reserva de identidade só permitida em homologation.');
  }
  const { data, error } = await supabaseAdmin.rpc('hub_fiscal_reserve_identity_and_enqueue', {
    p_clinic_id: input.clinicId,
    p_obligation_id: input.obligationId,
    p_snapshot_id: input.snapshotId,
    p_fiscal_emitter_id: input.fiscalEmitterId,
    p_environment: input.environment,
    p_model: input.model,
    p_serie: input.serie,
    p_document_number: input.documentNumber,
    p_payload_hash: input.payloadHash,
    p_operation_fingerprint: input.operationFingerprint,
    p_dps_id_45: input.dpsId45 ?? null,
    p_dps_id_42: input.dpsId42 ?? null,
  });
  if (error) throw new Error(error.message);
  return data as ReserveIdentityResult;
}

export async function leaseOutboxJob(workerId: string, leaseMs = 30_000) {
  const { data, error } = await supabaseAdmin.rpc('hub_fiscal_outbox_lease', {
    p_worker_id: workerId,
    p_lease_ms: leaseMs,
  });
  if (error) throw new Error(error.message);
  return data as { leased: boolean; reason?: string; job?: Record<string, unknown> };
}

export async function completeOutboxJob(opts: {
  jobId: string;
  fencingToken: number;
  status: 'succeeded' | 'failed_transient' | 'failed_permanent' | 'cancelled';
  errorSanitized?: string | null;
}) {
  const { data, error } = await supabaseAdmin.rpc('hub_fiscal_outbox_complete', {
    p_job_id: opts.jobId,
    p_fencing_token: opts.fencingToken,
    p_status: opts.status,
    p_error_sanitized: opts.errorSanitized ?? null,
  });
  if (error) throw new Error(error.message);
  return data as { ok: boolean; reason?: string; status?: string };
}

/**
 * Cria obrigação + snapshot mínimos para emissão manual de homologação (sem Fatia 5).
 */
export async function createManualHomologObligation(opts: {
  clinicId: string;
  unitId: string;
  fiscalEmitterId: string;
  netCents: number;
  headerDiscountAppliedCents?: number;
  headerDiscountAppliedKnown?: boolean;
  payloadHash: string;
}): Promise<{ obligationId: string; snapshotId: string }> {
  const { data: obl, error: oblErr } = await supabaseAdmin
    .from('fiscal_obligations')
    .insert({
      clinic_id: opts.clinicId,
      unit_id: opts.unitId,
      fiscal_emitter_id: opts.fiscalEmitterId,
      environment: 'homologation',
      model: 'nfse',
      operation_nature: 'service_execution',
      source_origin: 'manual_panel',
      obligation_status: 'snapshot_frozen',
    })
    .select('id')
    .single();
  if (oblErr) throw new Error(oblErr.message);

  const net = opts.netCents;
  const header = opts.headerDiscountAppliedCents ?? 0;
  const { data: snap, error: snapErr } = await supabaseAdmin
    .from('fiscal_allocation_snapshots')
    .insert({
      clinic_id: opts.clinicId,
      obligation_id: obl.id,
      revision_no: 1,
      net_amount_at_sale_cents: net,
      header_discount_applied_cents: header,
      header_discount_applied_known: opts.headerDiscountAppliedKnown !== false,
      total_gross_cents: net + header,
      total_item_discount_cents: 0,
      total_header_discount_cents: header,
      total_net_cents: net,
      frozen_at: new Date().toISOString(),
      payload_hash: opts.payloadHash,
    })
    .select('id')
    .single();
  if (snapErr) throw new Error(snapErr.message);

  return { obligationId: obl.id as string, snapshotId: snap.id as string };
}

export async function markDocumentAuthorized(opts: {
  clinicId: string;
  documentId: string;
  accessKey: string;
  nNfse?: string | null;
}) {
  const { error } = await supabaseAdmin
    .from('fiscal_documents')
    .update({
      legal_status: 'authorized',
      transmission_status: 'succeeded',
      access_key: opts.accessKey,
      updated_at: new Date().toISOString(),
    })
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.documentId);
  if (error) throw new Error(error.message);
}

const INLINE_B64_PREFIX = 'ephemeral:inline-b64:';

export async function saveEphemeralArtifact(opts: {
  clinicId: string;
  documentId: string;
  kind: 'signed_xml' | 'authorized_xml' | 'aux_pdf' | 'event_xml';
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

  // Imutabilidade: signed_xml / authorized_xml nunca são sobrescritos.
  if (opts.kind === 'signed_xml' || opts.kind === 'authorized_xml') {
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

  // event_xml: artefato separado (não mistura com XML autorizado).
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

export async function markDocumentCancelled(opts: {
  clinicId: string;
  documentId: string;
}) {
  const { error } = await supabaseAdmin
    .from('fiscal_documents')
    .update({
      legal_status: 'cancelled',
      event_status: 'cancel_authorized',
      updated_at: new Date().toISOString(),
    })
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.documentId);
  if (error) throw new Error(error.message);
}

/**
 * Marca documento em unknown_outcome após perda de resposta pós-HTTP.
 * Não cria nova identidade — recover_unknown deve consultar a SEFIN.
 */
export async function markDocumentUnknownOutcome(opts: {
  clinicId: string;
  documentId: string;
}) {
  const { error } = await supabaseAdmin
    .from('fiscal_documents')
    .update({
      transmission_status: 'unknown_outcome',
      updated_at: new Date().toISOString(),
    })
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.documentId);
  if (error) throw new Error(error.message);
}

/**
 * Enfileira recover_unknown idempotente (mesma clinic+document+fingerprint).
 * Não reserva nova numeração.
 */
export async function enqueueRecoverUnknownJob(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  documentId: string;
  operationFingerprint: string;
  payloadHash: string;
}): Promise<{ outboxJobId: string; created: boolean }> {
  const idempotencyKey = [
    'recover_unknown',
    opts.documentId,
    opts.operationFingerprint,
  ].join(':');

  const { data: existing } = await supabaseAdmin
    .from('fiscal_outbox_jobs')
    .select('id')
    .eq('clinic_id', opts.clinicId)
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle();

  if (existing?.id) {
    return { outboxJobId: String(existing.id), created: false };
  }

  const { data, error } = await supabaseAdmin
    .from('fiscal_outbox_jobs')
    .insert({
      clinic_id: opts.clinicId,
      fiscal_emitter_id: opts.fiscalEmitterId,
      document_id: opts.documentId,
      kind: 'recover_unknown',
      status: 'pending',
      idempotency_key: idempotencyKey,
      fencing_token: 0,
      attempt_no: 0,
      payload_hash: opts.payloadHash,
    })
    .select('id')
    .single();

  if (error) {
    // Corrida: outro worker inseriu a mesma chave
    if (/duplicate|unique/i.test(error.message)) {
      const { data: again } = await supabaseAdmin
        .from('fiscal_outbox_jobs')
        .select('id')
        .eq('clinic_id', opts.clinicId)
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();
      if (again?.id) return { outboxJobId: String(again.id), created: false };
    }
    throw new Error(error.message);
  }

  return { outboxJobId: String(data.id), created: true };
}

export async function markDocumentSuperseded(opts: {
  clinicId: string;
  documentId: string;
  supersededByDocumentId: string;
}) {
  const { error } = await supabaseAdmin
    .from('fiscal_documents')
    .update({
      legal_status: 'superseded',
      event_status: 'substitute_authorized',
      is_live: false,
      updated_at: new Date().toISOString(),
    })
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.documentId);
  if (error) throw new Error(error.message);

  const { error: linkErr } = await supabaseAdmin
    .from('fiscal_documents')
    .update({
      supersedes_document_id: opts.documentId,
      updated_at: new Date().toISOString(),
    })
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.supersededByDocumentId);
  if (linkErr) throw new Error(linkErr.message);
}
