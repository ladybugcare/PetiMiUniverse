import {
  buildTaxableCoverageFingerprint,
  checkTaxableCoverageDuplicity,
  type LiveCoverageRecord,
  type TaxableCoverageKey,
} from '../contracts/identity';

const BASE_KEY: TaxableCoverageKey = {
  clinicId: '11111111-1111-4111-8111-111111111111',
  fiscalEmitterId: '33333333-3333-4333-8333-333333333333',
  environment: 'homologation',
  model: 'nfce',
  operationNature: 'retail_sale',
  taxableItemKind: 'receivable_line',
  taxableItemId: '99999999-9999-4999-8999-999999999999',
};

describe('identidade fiscal e anti-duplicidade por cobertura tributável', () => {
  it('gera a mesma impressão digital independentemente de caminho (comanda, recebível, manual ou job) e revisão', () => {
    const fp1 = buildTaxableCoverageFingerprint(BASE_KEY);
    const fp2 = buildTaxableCoverageFingerprint({
      ...BASE_KEY,
      clinicId: BASE_KEY.clinicId.toUpperCase(),
      taxableItemId: BASE_KEY.taxableItemId.toUpperCase(),
    });
    expect(fp1).toBe(fp2);
  });

  it('impede duplicidade entre revisões diferentes da mesma obrigação', () => {
    const existing: LiveCoverageRecord = {
      coverageId: 'cov-1',
      obligationId: 'obl-1',
      snapshotRevisionNo: 1,
      documentId: 'doc-1',
      fingerprint: buildTaxableCoverageFingerprint(BASE_KEY),
      isLive: true,
      hasUnknownOutcome: false,
      requestOrigin: 'comanda_checkout',
    };

    const result = checkTaxableCoverageDuplicity({
      targetObligationId: 'obl-1',
      requestedKeys: [BASE_KEY],
      existingRecords: [existing],
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toBe('duplicate_live_coverage_same_obligation');
    }
  });

  it('impede duplicidade entre obrigações diferentes originadas por caminhos distintos (ex.: comanda vs painel manual)', () => {
    const existingFromComanda: LiveCoverageRecord = {
      coverageId: 'cov-1',
      obligationId: 'obl-comanda',
      snapshotRevisionNo: 1,
      documentId: 'doc-1',
      fingerprint: buildTaxableCoverageFingerprint(BASE_KEY),
      isLive: true,
      hasUnknownOutcome: false,
      requestOrigin: 'comanda_checkout',
    };

    const resultFromManual = checkTaxableCoverageDuplicity({
      targetObligationId: 'obl-manual',
      requestedKeys: [BASE_KEY],
      existingRecords: [existingFromComanda],
    });
    expect(resultFromManual.allowed).toBe(false);
    if (!resultFromManual.allowed) {
      expect(resultFromManual.reason).toBe('duplicate_live_coverage_other_obligation');
    }
  });

  it('bloqueia estritamente quando existe resultado desconhecido, mesmo se isLive=false', () => {
    const unknownRecord: LiveCoverageRecord = {
      coverageId: 'cov-unk',
      obligationId: 'obl-1',
      snapshotRevisionNo: 1,
      documentId: 'doc-unk',
      fingerprint: buildTaxableCoverageFingerprint(BASE_KEY),
      isLive: false,
      hasUnknownOutcome: true,
      requestOrigin: 'background_job',
    };

    const result = checkTaxableCoverageDuplicity({
      targetObligationId: 'obl-2',
      requestedKeys: [BASE_KEY],
      existingRecords: [unknownRecord],
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toBe('blocked_by_unknown_outcome');
    }
  });

  it('permite nova emissão apenas quando cobertura anterior foi encerrada definitivamente (sem unknown outcome)', () => {
    const cancelledRecord: LiveCoverageRecord = {
      coverageId: 'cov-cancelled',
      obligationId: 'obl-1',
      snapshotRevisionNo: 1,
      documentId: 'doc-cancelled',
      fingerprint: buildTaxableCoverageFingerprint(BASE_KEY),
      isLive: false,
      hasUnknownOutcome: false,
      requestOrigin: 'receivable',
    };

    const result = checkTaxableCoverageDuplicity({
      targetObligationId: 'obl-2',
      requestedKeys: [BASE_KEY],
      existingRecords: [cancelledRecord],
    });
    expect(result).toEqual({ allowed: true });
  });
});
