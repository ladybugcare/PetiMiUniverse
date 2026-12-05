import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { issueNfceHomologationSim } from './homologationSimIssue.js';

describe('issueNfceHomologationSim', () => {
  it('monta rascunho tpAmb=2 e contingência tpEmis=9 sem credencial governo', () => {
    const result = issueNfceHomologationSim({
      emitCnpj: '11222333000181',
      emitIe: '123456789012',
      cMun: '3550308',
      vItemCents: 1000,
      includeContingencyDraft: true,
    });
    assert.equal(result.mode, 'sim');
    assert.equal(result.tpAmb, 2);
    assert.equal(result.governmentLive, false);
    assert.equal(result.gate0Status, 'closed');
    assert.equal(result.draft.modelo, '65');
    assert.equal(result.draft.tpEmis, 1);
    assert.ok(result.contingencyDraft);
    assert.equal(result.contingencyDraft!.tpEmis, 9);
    assert.equal(result.eventCodes.cancelamento, '110111');
    assert.ok(result.draft.warnings.length >= 1);
  });

  it('rejeita CNPJ inválido', () => {
    assert.throws(() =>
      issueNfceHomologationSim({
        emitCnpj: '123',
        emitIe: '1',
        cMun: '3550308',
      }),
    );
  });
});
