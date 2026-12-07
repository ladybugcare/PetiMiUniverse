/** Stub de tipagem CJS — runtime resolve `@petimi/fiscal-engine/outbox` no pacote ESM. */

export class InMemoryDurableOutboxStore {
  constructor(_snapshot?: { jobs: unknown[] }) {}

  reserveIdentityAndEnqueue(_input: Record<string, unknown>): {
    identityReservedBeforeHttp: true;
    outboxJob: { jobId: string; documentId: string | null };
    documentIdentityKey: string;
  } {
    throw new Error('fiscal-engine stub: somente tipagem do build CJS');
  }

  enqueue(_input: {
    clinicId: string;
    fiscalEmitterId: string;
    documentId: string | null;
    kind: string;
    operationFingerprint: string;
    payloadHash: string;
    nowIso?: string;
  }): { jobId: string; documentId: string | null } {
    throw new Error('fiscal-engine stub: somente tipagem do build CJS');
  }

  leaseNext(_opts: {
    workerId: string;
    leaseMs: number;
    nowIso?: string;
  }):
    | { leased: true; job: { jobId: string }; fencingToken: number }
    | { leased: false; reason: string } {
    throw new Error('fiscal-engine stub: somente tipagem do build CJS');
  }

  complete(_opts: {
    jobId: string;
    fencingToken: number;
    status: string;
    nowIso?: string;
  }): { ok: boolean; reason?: string } {
    throw new Error('fiscal-engine stub: somente tipagem do build CJS');
  }

  simulateProcessRestart(): InMemoryDurableOutboxStore {
    return new InMemoryDurableOutboxStore();
  }
}
