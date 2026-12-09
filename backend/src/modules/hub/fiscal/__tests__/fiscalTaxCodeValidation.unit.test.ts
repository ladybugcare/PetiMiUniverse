import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertCodesReadyForApproval,
  computeHasValidTaxCodes,
  listTaxCodeProblems,
} from '../fiscalTaxCodeValidation';

const NFSE_OK = { c_trib_nac: '050801', iss_trib_issqn: 1, iss_tp_ret_issqn: 1 };

describe('computeHasValidTaxCodes', () => {
  it('NFS-e exige cTribNac de 6 dígitos e a tributação/retenção do ISSQN', () => {
    assert.equal(computeHasValidTaxCodes('nfse', NFSE_OK), true);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, c_trib_nac: '  ' }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, c_trib_nac: '05938' }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, c_trib_nac: '05.08.01' }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { c_trib_nac: '050801' }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { ncm: '30049099' }), false);
  });

  it('NFS-e valida formatos opcionais e faixas do ISS', () => {
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, c_trib_mun: '001', nbs: '123456789' }), true);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, c_trib_mun: '1' }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, nbs: '1234' }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, iss_trib_issqn: 5 }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, iss_tp_ret_issqn: 0 }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, iss_p_aliq: '2.5' }), true);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, iss_p_aliq: 6 }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { ...NFSE_OK, iss_p_aliq: 0 }), false);
  });

  it('NFC-e exige NCM (8), CFOP de saída e CSOSN (3)', () => {
    const ok = { ncm: '30049099', cfop: '5102', csosn: '102' };
    assert.equal(computeHasValidTaxCodes('nfce', ok), true);
    assert.equal(computeHasValidTaxCodes('nfce', { ncm: '30049099', cfop: '5102' }), false);
    assert.equal(computeHasValidTaxCodes('nfce', { ...ok, ncm: '3004909' }), false);
    assert.equal(computeHasValidTaxCodes('nfce', { ...ok, cfop: '1102' }), false);
    assert.equal(computeHasValidTaxCodes('nfce', { ...ok, cest: '123' }), false);
    assert.equal(computeHasValidTaxCodes('nfce', { ...ok, pis_cst: '1' }), false);
  });

  it('external_nfe55 não é aprovável pelo Hub', () => {
    assert.equal(computeHasValidTaxCodes('external_nfe55', { ncm: '30049099', cfop: '5102' }), false);
  });
});

describe('assertCodesReadyForApproval', () => {
  it('rejeita NFS-e sem cTribNac e lista todos os problemas', () => {
    assert.throws(() => assertCodesReadyForApproval('nfse', {}), /código tributário nacional/i);
    assert.equal(listTaxCodeProblems('nfse', {}).length, 3);
  });

  it('mensagem do código inválido mostra o valor recebido', () => {
    assert.throws(
      () => assertCodesReadyForApproval('nfse', { ...NFSE_OK, c_trib_nac: '05938' }),
      /cTribNac "05938" inválido: deve ter 6 dígitos/,
    );
  });

  it('aceita NFS-e completa', () => {
    assert.doesNotThrow(() => assertCodesReadyForApproval('nfse', NFSE_OK));
  });
});
