import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertCodesReadyForApproval,
  computeHasValidTaxCodes,
} from '../fiscalTaxCodeValidation';

describe('computeHasValidTaxCodes', () => {
  it('NFS-e exige c_trib_nac', () => {
    assert.equal(computeHasValidTaxCodes('nfse', { c_trib_nac: '010101' }), true);
    assert.equal(computeHasValidTaxCodes('nfse', { c_trib_nac: '  ' }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { ncm: '30049099' }), false);
  });

  it('NFC-e exige NCM + CFOP + CSOSN', () => {
    assert.equal(
      computeHasValidTaxCodes('nfce', { ncm: '30049099', cfop: '5102', csosn: '102' }),
      true,
    );
    assert.equal(computeHasValidTaxCodes('nfce', { ncm: '30049099', cfop: '5102' }), false);
  });

  it('external_nfe55 não é aprovável nesta fatia', () => {
    assert.equal(computeHasValidTaxCodes('external_nfe55', { ncm: 'x' }), false);
  });
});

describe('assertCodesReadyForApproval', () => {
  it('rejeita draft NFS-e sem cTribNac', () => {
    assert.throws(() => assertCodesReadyForApproval('nfse', {}), /código tributário nacional/i);
  });

  it('aceita NFS-e com cTribNac', () => {
    assert.doesNotThrow(() =>
      assertCodesReadyForApproval('nfse', { c_trib_nac: '010101' }),
    );
  });
});
