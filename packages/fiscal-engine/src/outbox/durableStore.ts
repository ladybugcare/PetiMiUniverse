/**
 * Outbox durável + protocolo de identidade fiscal pré-transmissão (ADR-F05).
 *
 * A implementação em memória simula PostgreSQL (`fiscal_outbox_jobs`) para testes
 * de lease/fencing/recovery após "reinício". O adapter SQL real será ligado após
 * aprovação/aplicação das migrations 195–198.
 */

import {
  assertFencingToken,
  buildOutboxIdempotencyKey,
  nextFencingToken,
  type FiscalOutboxJob,
  type FiscalOutboxJobKind,
  type FiscalOutboxJobStatus,
  type LeaseOutboxJobResult,
} from './types.js';

export type DurableOutboxSnapshot = {
  jobs: FiscalOutboxJob[];
  /** Identidades fiscais já reservadas (serie/número) — sobrevivem a reinício. */
  identityKeys?: string[];
};

export type EnqueueOutboxInput = {
  clinicId: string;
  fiscalEmitterId: string;
  documentId: string | null;
  eventId?: string | null;
  kind: FiscalOutboxJobKind;
  operationFingerprint: string;
  payloadHash: string;
  nowIso?: string;
};

/**
 * Reserva identidade fiscal + enfileira outbox na mesma unidade lógica de trabalho.
 * Em produção isso deve ocorrer em uma única transação PostgreSQL.
 */
export type IdentityBeforeTransmitInput = {
  clinicId: string;
  fiscalEmitterId: string;
  environment: 'homologation' | 'production';
  model: 'nfse' | 'nfce';
  serie: string;
  documentNumber: string;
  obligationId: string;
  operationFingerprint: string;
  payloadHash: string;
  nowIso?: string;
};

export type IdentityBeforeTransmitResult = {
  documentIdentityKey: string;
  outboxJob: FiscalOutboxJob;
  transmissionAllowed: true;
  /**
   * Proibido transmitir se já existir documento vivo / unknown sem reconciliação.
   * Este flag é sempre true no caminho feliz da reserva atômica.
   */
  identityReservedBeforeHttp: true;
};

function nowOr(iso?: string): string {
  return iso ?? new Date().toISOString();
}

function cloneJob(job: FiscalOutboxJob): FiscalOutboxJob {
  return { ...job };
}

/**
 * Store durável em memória com hidratação (simula reinício do processo).
 */
export class InMemoryDurableOutboxStore {
  private jobs = new Map<string, FiscalOutboxJob>();
  private identityKeys = new Set<string>();

  constructor(snapshot?: DurableOutboxSnapshot) {
    if (snapshot) this.hydrate(snapshot);
  }

  hydrate(snapshot: DurableOutboxSnapshot): void {
    this.jobs.clear();
    this.identityKeys.clear();
    for (const job of snapshot.jobs) {
      this.jobs.set(job.jobId, cloneJob(job));
    }
    for (const key of snapshot.identityKeys ?? []) {
      this.identityKeys.add(key);
    }
  }

  exportSnapshot(): DurableOutboxSnapshot {
    return {
      jobs: [...this.jobs.values()].map(cloneJob),
      identityKeys: [...this.identityKeys],
    };
  }

  /**
   * Simula reinício: novo store hidratado a partir do snapshot persistido.
   */
  simulateProcessRestart(): InMemoryDurableOutboxStore {
    return new InMemoryDurableOutboxStore(this.exportSnapshot());
  }

  buildDocumentIdentityKey(parts: {
    clinicId: string;
    fiscalEmitterId: string;
    environment: string;
    model: string;
    serie: string;
    documentNumber: string;
  }): string {
    return [
      parts.clinicId,
      parts.fiscalEmitterId,
      parts.environment,
      parts.model,
      parts.serie,
      parts.documentNumber,
    ]
      .map((p) => p.trim().toLowerCase())
      .join('|');
  }

  /**
   * Protocolo obrigatório: identidade reservada + job outbox antes de qualquer HTTP.
   */
  reserveIdentityAndEnqueue(input: IdentityBeforeTransmitInput): IdentityBeforeTransmitResult {
    if (input.environment === 'production') {
      throw new Error('Reserva de identidade em production bloqueada (Gate 0 / tpAmb=1).');
    }
    const identityKey = this.buildDocumentIdentityKey(input);
    if (this.identityKeys.has(identityKey)) {
      throw new Error(
        `Identidade fiscal já reservada (${identityKey}). Proibido nova transmissão sem encerrar is_live / unknown.`,
      );
    }
    this.identityKeys.add(identityKey);

    const job = this.enqueue({
      clinicId: input.clinicId,
      fiscalEmitterId: input.fiscalEmitterId,
      documentId: `doc:${identityKey}`,
      kind: 'transmit_document',
      operationFingerprint: input.operationFingerprint,
      payloadHash: input.payloadHash,
      nowIso: input.nowIso,
    });

    return {
      documentIdentityKey: identityKey,
      outboxJob: job,
      transmissionAllowed: true,
      identityReservedBeforeHttp: true,
    };
  }

  enqueue(input: EnqueueOutboxInput): FiscalOutboxJob {
    const idempotencyKey = buildOutboxIdempotencyKey({
      clinicId: input.clinicId,
      kind: input.kind,
      documentId: input.documentId,
      eventId: input.eventId ?? null,
      operationFingerprint: input.operationFingerprint,
    });
    for (const existing of this.jobs.values()) {
      if (existing.clinicId === input.clinicId && existing.idempotencyKey === idempotencyKey) {
        return cloneJob(existing);
      }
    }
    const ts = nowOr(input.nowIso);
    const job: FiscalOutboxJob = {
      jobId: `job_${this.jobs.size + 1}_${Math.random().toString(36).slice(2, 8)}`,
      clinicId: input.clinicId,
      fiscalEmitterId: input.fiscalEmitterId,
      documentId: input.documentId,
      eventId: input.eventId ?? null,
      kind: input.kind,
      status: 'pending',
      idempotencyKey,
      fencingToken: 0,
      attemptNo: 0,
      leaseExpiresAtIso: null,
      workerId: null,
      payloadHash: input.payloadHash,
      lastErrorSanitized: null,
      createdAtIso: ts,
      updatedAtIso: ts,
    };
    this.jobs.set(job.jobId, job);
    return cloneJob(job);
  }

  /**
   * Equivalente a `SELECT ... FOR UPDATE SKIP LOCKED` + bump de fencing.
   */
  leaseNext(opts: {
    workerId: string;
    leaseMs: number;
    nowIso?: string;
  }): LeaseOutboxJobResult {
    const nowIso = nowOr(opts.nowIso);
    const nowMs = Date.parse(nowIso);
    for (const job of this.jobs.values()) {
      const leaseExpired =
        job.status === 'leased' &&
        job.leaseExpiresAtIso != null &&
        Date.parse(job.leaseExpiresAtIso) <= nowMs;
      if (job.status === 'pending' || leaseExpired) {
        const fencingToken = nextFencingToken(job.fencingToken);
        job.status = 'leased';
        job.fencingToken = fencingToken;
        job.attemptNo += 1;
        job.workerId = opts.workerId;
        job.leaseExpiresAtIso = new Date(nowMs + opts.leaseMs).toISOString();
        job.updatedAtIso = nowIso;
        return { leased: true, job: cloneJob(job), fencingToken };
      }
    }
    return { leased: false, reason: 'empty' };
  }

  complete(opts: {
    jobId: string;
    fencingToken: number;
    status: Extract<FiscalOutboxJobStatus, 'succeeded' | 'failed_transient' | 'failed_permanent'>;
    nowIso?: string;
    errorSanitized?: string | null;
  }): { ok: true } | { ok: false; reason: string } {
    const job = this.jobs.get(opts.jobId);
    if (!job) return { ok: false, reason: 'job_not_found' };
    const nowIso = nowOr(opts.nowIso);
    const fence = assertFencingToken({
      expected: opts.fencingToken,
      observed: job.fencingToken,
      leaseExpiresAtIso: job.leaseExpiresAtIso,
      nowIso,
    });
    if (!fence.valid) return { ok: false, reason: fence.reason ?? 'invalid_fence' };
    job.status = opts.status;
    job.lastErrorSanitized = opts.errorSanitized ?? null;
    job.leaseExpiresAtIso = null;
    job.workerId = null;
    job.updatedAtIso = nowIso;
    return { ok: true };
  }

  listByStatus(status: FiscalOutboxJobStatus): FiscalOutboxJob[] {
    return [...this.jobs.values()].filter((j) => j.status === status).map(cloneJob);
  }
}
