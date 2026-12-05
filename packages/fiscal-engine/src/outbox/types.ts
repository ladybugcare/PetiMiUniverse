/**
 * Outbox fiscal transacional em PostgreSQL (ADR-F05) — contratos isolados da Fatia 4.
 * Sem Redis/BullMQ. Persistência real depende das migrations 195+ (aguardando aprovação ADR-F02).
 */

export type FiscalOutboxJobKind =
  | 'transmit_document'
  | 'recover_unknown'
  | 'transmit_event'
  | 'sync_contingency'
  | 'deliver_customer_artifact';

export type FiscalOutboxJobStatus =
  | 'pending'
  | 'leased'
  | 'succeeded'
  | 'failed_transient'
  | 'failed_permanent'
  | 'cancelled';

export type FiscalOutboxJob = {
  jobId: string;
  clinicId: string;
  fiscalEmitterId: string;
  documentId: string | null;
  eventId: string | null;
  kind: FiscalOutboxJobKind;
  status: FiscalOutboxJobStatus;
  idempotencyKey: string;
  fencingToken: number;
  attemptNo: number;
  leaseExpiresAtIso: string | null;
  workerId: string | null;
  payloadHash: string;
  lastErrorSanitized: string | null;
  createdAtIso: string;
  updatedAtIso: string;
};

export type LeaseOutboxJobResult =
  | { leased: true; job: FiscalOutboxJob; fencingToken: number }
  | { leased: false; reason: 'empty' | 'already_leased' | 'stale_fencing' };

/**
 * Incrementa fencing token monotônico. Qualquer conclusão com token menor que o atual é rejeitada.
 */
export function nextFencingToken(current: number): number {
  if (!Number.isSafeInteger(current) || current < 0) {
    throw new Error(`fencingToken inválido: ${current}`);
  }
  return current + 1;
}

/**
 * Verifica se o worker ainda detém o lease com o fencing token esperado.
 */
export function assertFencingToken(opts: {
  expected: number;
  observed: number;
  leaseExpiresAtIso: string | null;
  nowIso: string;
}): { valid: boolean; reason?: string } {
  if (opts.observed !== opts.expected) {
    return { valid: false, reason: 'stale_fencing_token' };
  }
  if (opts.leaseExpiresAtIso && opts.leaseExpiresAtIso < opts.nowIso) {
    return { valid: false, reason: 'lease_expired' };
  }
  return { valid: true };
}

/**
 * Chave de idempotência canônica do outbox — independente do caminho de disparo.
 */
export function buildOutboxIdempotencyKey(parts: {
  clinicId: string;
  kind: FiscalOutboxJobKind;
  documentId?: string | null;
  eventId?: string | null;
  operationFingerprint: string;
}): string {
  return [
    parts.clinicId.trim().toLowerCase(),
    parts.kind,
    parts.documentId?.trim().toLowerCase() ?? '-',
    parts.eventId?.trim().toLowerCase() ?? '-',
    parts.operationFingerprint.trim().toLowerCase(),
  ].join(':');
}
