import { InMemoryDurableOutboxStore } from '@petimi/fiscal-engine/outbox';

describe('outbox concorrência e perda de resposta (zero duplicidade)', () => {
  it('dois workers: apenas o fencing vigente completa; identidade não é recriada', () => {
    const store = new InMemoryDurableOutboxStore();
    const reserved = store.reserveIdentityAndEnqueue({
      clinicId: 'c1',
      fiscalEmitterId: 'e1',
      environment: 'homologation',
      model: 'nfse',
      serie: '1',
      documentNumber: '77',
      obligationId: 'o1',
      operationFingerprint: 'fp-77',
      payloadHash: 'h',
      nowIso: '2026-12-05T15:00:00.000Z',
    });

    const w1 = store.leaseNext({
      workerId: 'w1',
      leaseMs: 1000,
      nowIso: '2026-12-05T15:00:00.000Z',
    });
    expect(w1.leased).toBe(true);
    if (!w1.leased) return;

    // Simula queda sem complete → reinício após lease expirar
    const restarted = store.simulateProcessRestart();
    const w2 = restarted.leaseNext({
      workerId: 'w2',
      leaseMs: 5000,
      nowIso: '2026-12-05T15:00:02.000Z',
    });
    expect(w2.leased).toBe(true);
    if (!w2.leased) return;
    expect(w2.fencingToken).toBeGreaterThan(w1.fencingToken);

    const stale = restarted.complete({
      jobId: w2.job.jobId,
      fencingToken: w1.fencingToken,
      status: 'succeeded',
      nowIso: '2026-12-05T15:00:03.000Z',
    });
    expect(stale.ok).toBe(false);

    // Tentativa de nova identidade (duplicata) bloqueada
    expect(() =>
      restarted.reserveIdentityAndEnqueue({
        clinicId: 'c1',
        fiscalEmitterId: 'e1',
        environment: 'homologation',
        model: 'nfse',
        serie: '1',
        documentNumber: '77',
        obligationId: 'o2',
        operationFingerprint: 'fp-other',
        payloadHash: 'h2',
      }),
    ).toThrow(/já reservada/);

    const ok = restarted.complete({
      jobId: w2.job.jobId,
      fencingToken: w2.fencingToken,
      status: 'succeeded',
      nowIso: '2026-12-05T15:00:03.000Z',
    });
    expect(ok.ok).toBe(true);
    expect(reserved.identityReservedBeforeHttp).toBe(true);
  });

  it('perda de resposta após reserva: recover_unknown sem nova identidade + concorrência de workers', () => {
    const store = new InMemoryDurableOutboxStore();
    const reserved = store.reserveIdentityAndEnqueue({
      clinicId: 'c1',
      fiscalEmitterId: 'e1',
      environment: 'homologation',
      model: 'nfse',
      serie: '1',
      documentNumber: '199607',
      obligationId: 'o-live',
      operationFingerprint: 'dps42-199607',
      payloadHash: 'payload-h',
      nowIso: '2026-12-05T16:00:00.000Z',
    });

    const transmitLease = store.leaseNext({
      workerId: 'issuer',
      leaseMs: 1000,
      nowIso: '2026-12-05T16:00:00.000Z',
    });
    expect(transmitLease.leased).toBe(true);
    if (!transmitLease.leased) return;

    // HTTP sem resposta → job transient + enqueue recover_unknown (mesma identidade)
    store.complete({
      jobId: transmitLease.job.jobId,
      fencingToken: transmitLease.fencingToken,
      status: 'failed_transient',
      nowIso: '2026-12-05T16:00:01.000Z',
    });

    const recoverA = store.enqueue({
      clinicId: 'c1',
      fiscalEmitterId: 'e1',
      documentId: reserved.outboxJob.documentId,
      kind: 'recover_unknown',
      operationFingerprint: 'dps42-199607',
      payloadHash: 'payload-h',
      nowIso: '2026-12-05T16:00:01.100Z',
    });
    const recoverB = store.enqueue({
      clinicId: 'c1',
      fiscalEmitterId: 'e1',
      documentId: reserved.outboxJob.documentId,
      kind: 'recover_unknown',
      operationFingerprint: 'dps42-199607',
      payloadHash: 'payload-h',
      nowIso: '2026-12-05T16:00:01.200Z',
    });
    expect(recoverA.jobId).toBe(recoverB.jobId);

    // Dois workers disputam o recover; fencing rejeita o stale
    const w1 = store.leaseNext({
      workerId: 'recover-1',
      leaseMs: 500,
      nowIso: '2026-12-05T16:00:02.000Z',
    });
    expect(w1.leased).toBe(true);
    if (!w1.leased) return;

    const afterExpiry = store.simulateProcessRestart();
    const w2 = afterExpiry.leaseNext({
      workerId: 'recover-2',
      leaseMs: 5000,
      nowIso: '2026-12-05T16:00:03.000Z',
    });
    expect(w2.leased).toBe(true);
    if (!w2.leased) return;
    expect(w2.fencingToken).toBeGreaterThan(w1.fencingToken);

    expect(
      afterExpiry.complete({
        jobId: w2.job.jobId,
        fencingToken: w1.fencingToken,
        status: 'succeeded',
        nowIso: '2026-12-05T16:00:03.500Z',
      }).ok,
    ).toBe(false);

    expect(
      afterExpiry.complete({
        jobId: w2.job.jobId,
        fencingToken: w2.fencingToken,
        status: 'succeeded',
        nowIso: '2026-12-05T16:00:03.500Z',
      }).ok,
    ).toBe(true);

    // Nova identidade com mesmo nDPS continua proibida
    expect(() =>
      afterExpiry.reserveIdentityAndEnqueue({
        clinicId: 'c1',
        fiscalEmitterId: 'e1',
        environment: 'homologation',
        model: 'nfse',
        serie: '1',
        documentNumber: '199607',
        obligationId: 'o-dup',
        operationFingerprint: 'other',
        payloadHash: 'h2',
      }),
    ).toThrow(/já reservada/);
  });
});
