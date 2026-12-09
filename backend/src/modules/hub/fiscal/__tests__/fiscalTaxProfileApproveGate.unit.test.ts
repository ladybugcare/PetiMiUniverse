import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertCodesReadyForApproval,
  computeHasValidTaxCodes,
} from '../fiscalTaxCodeValidation';

/**
 * Espelha a política de approve: draft pode ter códigos preenchidos,
 * mas has_valid_tax_codes só fica true no instante da aprovação explícita.
 */
function draftVersionGate(input: {
  targetModel: string;
  codes: Parameters<typeof computeHasValidTaxCodes>[1];
  explicitApprove: boolean;
}): { canApprove: boolean; has_valid_tax_codes: boolean; approval_status: string } {
  const ready = computeHasValidTaxCodes(input.targetModel, input.codes);
  if (!input.explicitApprove) {
    return { canApprove: ready, has_valid_tax_codes: false, approval_status: 'draft' };
  }
  assertCodesReadyForApproval(input.targetModel, input.codes);
  return { canApprove: true, has_valid_tax_codes: true, approval_status: 'approved' };
}

describe('aprovação explícita de perfil — gate', () => {
  it('não marca has_valid_tax_codes em rascunho mesmo com códigos', () => {
    const r = draftVersionGate({
      targetModel: 'nfse',
      codes: { c_trib_nac: '010101', iss_trib_issqn: 1, iss_tp_ret_issqn: 1 },
      explicitApprove: false,
    });
    assert.equal(r.has_valid_tax_codes, false);
    assert.equal(r.approval_status, 'draft');
    assert.equal(r.canApprove, true);
  });

  it('só após approve explícito fica approved + valid', () => {
    const r = draftVersionGate({
      targetModel: 'nfce',
      codes: { ncm: '30049099', cfop: '5102', csosn: '102' },
      explicitApprove: true,
    });
    assert.equal(r.has_valid_tax_codes, true);
    assert.equal(r.approval_status, 'approved');
  });

  it('bloqueia approve sem códigos mínimos', () => {
    assert.throws(() =>
      draftVersionGate({
        targetModel: 'nfse',
        codes: {},
        explicitApprove: true,
      }),
    );
  });
});
