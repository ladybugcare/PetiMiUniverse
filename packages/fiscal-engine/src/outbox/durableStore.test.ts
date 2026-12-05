import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InMemoryDurableOutboxStore } from './durableStore.js';

describe('outbox durável + identidade pré-transmissão', () => {
  it('reserva identidade e enfileira antes de qualquer HTTP', () => {
    const store = new InMemoryDurableOutboxStore();
    const reserved = store.reserveIdentityAndEnqueue({
      clinicId: 'clinic-a',
      fiscalEmitterId: 'emitter-1',
      environment: 'homologation',
      model: 'nfse',
      serie: '1',
      documentNumber: '1001',
      obligationId: 'obl-1',
      operationFingerprint: 'fp-1',
      payloadHash: 'hash-1',
      nowIso: '2026-12-05T12:00:00.000Z',
    });
    assert.equal(reserved.identityReservedBeforeHttp, true);
    assert.equal(reserved.outboxJob.status, 'pending');
    assert.equal(reserved.outboxJob.kind, 'transmit_document');
    assert.ok(reserved.documentIdentityKey.includes('1001'));
  });

  it('bloqueia segunda reserva da mesma identidade fiscal', () => {
    const store = new InMemoryDurableOutboxStore();
    const input = {
      clinicId: 'clinic-a',
      fiscalEmitterId: 'emitter-1',
      environment: 'homologation' as const,
      model: 'nfse' as const,
      serie: '1',
      documentNumber: '1001',
      obligationId: 'obl-1',
      operationFingerprint: 'fp-1',
      payloadHash: 'hash-1',
    };
    store.reserveIdentityAndEnqueue(input);
    assert.throws(() => store.reserveIdentityAndEnqueue({ ...input, operationFingerprint: 'fp-2' }));
  });

  it('bloqueia reserva em environment=production', () => {
    const store = new InMemoryDurableOutboxStore();
    assert.throws(() =>
      store.reserveIdentityAndEnqueue({
        clinicId: 'clinic-a',
        fiscalEmitterId: 'emitter-1',
        environment: 'production',
        model: 'nfse',
        serie: '1',
        documentNumber: '1',
        obligationId: 'obl-1',
        operationFingerprint: 'fp',
        payloadHash: 'h',
      }),
    );
  });

  it('recupera job leased expirado após reinício do processo (fencing)', () => {
    const store = new InMemoryDurableOutboxStore();
    store.reserveIdentityAndEnqueue({
      clinicId: 'clinic-a',
      fiscalEmitterId: 'emitter-1',
      environment: 'homologation',
      model: 'nfse',
      serie: '1',
      documentNumber: '42',
      obligationId: 'obl-1',
      operationFingerprint: 'fp-restart',
      payloadHash: 'hash',
      nowIso: '2026-12-05T12:00:00.000Z',
    });

    const lease1 = store.leaseNext({
      workerId: 'worker-a',
      leaseMs: 1000,
      nowIso: '2026-12-05T12:00:00.000Z',
    });
    assert.equal(lease1.leased, true);
    if (!lease1.leased) return;

    // Reinício com lease ainda "ativo" no relógio antigo — snapshot preserva estado
    const afterCrash = store.simulateProcessRestart();
    // Relógio avançou além do lease → recovery
    const lease2 = afterCrash.leaseNext({
      workerId: 'worker-b',
      leaseMs: 5000,
      nowIso: '2026-12-05T12:00:02.000Z',
    });
    assert.equal(lease2.leased, true);
    if (!lease2.leased) return;
    assert.equal(lease2.fencingToken, lease1.fencingToken + 1);
    assert.equal(lease2.job.workerId, 'worker-b');

    // Worker antigo com fencing stale falha ao completar
    const stale = afterCrash.complete({
      jobId: lease2.job.jobId,
      fencingToken: lease1.fencingToken,
      status: 'succeeded',
      nowIso: '2026-12-05T12:00:03.000Z',
    });
    assert.equal(stale.ok, false);

    const ok = afterCrash.complete({
      jobId: lease2.job.jobId,
      fencingToken: lease2.fencingToken,
      status: 'succeeded',
      nowIso: '2026-12-05T12:00:03.000Z',
    });
    assert.equal(ok.ok, true);
    assert.equal(afterCrash.listByStatus('succeeded').length, 1);
  });

  it('é idempotente no enqueue pela mesma chave', () => {
    const store = new InMemoryDurableOutboxStore();
    const a = store.enqueue({
      clinicId: 'c1',
      fiscalEmitterId: 'e1',
      documentId: 'd1',
      kind: 'recover_unknown',
      operationFingerprint: 'same',
      payloadHash: 'h',
    });
    const b = store.enqueue({
      clinicId: 'c1',
      fiscalEmitterId: 'e1',
      documentId: 'd1',
      kind: 'recover_unknown',
      operationFingerprint: 'same',
      payloadHash: 'h2',
    });
    assert.equal(a.jobId, b.jobId);
    assert.equal(a.payloadHash, 'h');
  });
});
