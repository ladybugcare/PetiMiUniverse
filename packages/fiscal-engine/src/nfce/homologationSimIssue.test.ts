import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { issueNfceHomologationSim } from './homologationSimIssue.js';

describe('issueNfceHomologationSim', () => {
  it('monta rascunho tpAmb=2 e contingência tpEmis=9 sem credencial governo (avulso explícito)', () => {
    const result = issueNfceHomologationSim({
      emitCnpj: '11222333000181',
      emitIe: '123456789012',
      cMun: '3550308',
      vItemCents: 1000,
      includeContingencyDraft: true,
      allowAccountingPlaceholders: true,
    });
    assert.equal(result.mode, 'sim');
    assert.equal(result.tpAmb, 2);
    assert.equal(result.governmentLive, false);
    assert.equal(result.gate0Status, 'closed');
    assert.equal(result.accountingPlaceholders, true);
    assert.equal(result.draft.modelo, '65');
    assert.equal(result.draft.tpEmis, 1);
    assert.ok(result.contingencyDraft);
    assert.equal(result.contingencyDraft!.tpEmis, 9);
    assert.equal(result.eventCodes.cancelamento, '110111');
    assert.ok(result.draft.warnings.length >= 1);
  });

  it('reusa catálogo com códigos do perfil — sem placeholders', () => {
    const result = issueNfceHomologationSim({
      emitCnpj: '11222333000181',
      emitIe: '123456789012',
      cMun: '3550308',
      vItemCents: 2590,
      xProd: 'Ração premium 1kg',
      cProd: 'SKU-123',
      ncm: '23091000',
      cfop: '5102',
      csosn: '102',
      allowAccountingPlaceholders: false,
      includeContingencyDraft: false,
    });
    assert.equal(result.accountingPlaceholders, false);
    assert.equal(result.draft.items[0]?.xProd, 'Ração premium 1kg');
    assert.equal(result.draft.items[0]?.ncm, '23091000');
  });

  it('bloqueia catálogo sem NCM/CFOP/CSOSN (sem fallback silencioso)', () => {
    assert.throws(
      () =>
        issueNfceHomologationSim({
          emitCnpj: '11222333000181',
          emitIe: '123456789012',
          cMun: '3550308',
          vItemCents: 1000,
          xProd: 'Produto sem perfil',
          allowAccountingPlaceholders: false,
        }),
      /perfil aprovado|Enquadramento tributário/i,
    );
  });

  it('rejeita CNPJ inválido', () => {
    assert.throws(() =>
      issueNfceHomologationSim({
        emitCnpj: '123',
        emitIe: '1',
        cMun: '3550308',
        vItemCents: 100,
        allowAccountingPlaceholders: true,
      }),
    );
  });
});
