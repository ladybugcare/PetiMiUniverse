import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeCnpjCheckDigits,
  isValidFiscalCnpj,
  isValidFiscalCpf,
  parseFiscalTaxId,
} from '../fiscalTaxId';

describe('CPF/CNPJ fiscal', () => {
  it('valida CPF com e sem máscara e recusa DV errado e repetidos', () => {
    assert.equal(isValidFiscalCpf('111.444.777-35'), true);
    assert.equal(isValidFiscalCpf('11144477735'), true);
    assert.equal(isValidFiscalCpf('11144477736'), false);
    assert.equal(isValidFiscalCpf('00000000000'), false);
    assert.equal(isValidFiscalCpf('1114447773'), false);
  });

  it('valida CNPJ numérico e alfanumérico (exemplo oficial 12.ABC.345/01DE-35)', () => {
    assert.equal(isValidFiscalCnpj('11.222.333/0001-81'), true);
    assert.equal(isValidFiscalCnpj('11222333000182'), false);
    assert.equal(isValidFiscalCnpj('12.ABC.345/01DE-35'), true);
    assert.equal(isValidFiscalCnpj('12abc34501de35'), true);
    assert.equal(isValidFiscalCnpj('12ABC34501DE36'), false);
    assert.equal(isValidFiscalCnpj('12ABC34501DEA5'), false);
    assert.equal(isValidFiscalCnpj('00000000000000'), false);
  });

  it('concorda com sinete/validators em bases aleatórias numéricas e alfanuméricas', async () => {
    const { cnpjValido, cpfValido } = (await import('sinete/validators')) as {
      cnpjValido: (v: string) => boolean;
      cpfValido: (v: string) => boolean;
    };
    const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let seed = 20261209;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let i = 0; i < 500; i++) {
      const base = Array.from({ length: 12 }, () => alphabet[rnd(i % 2 ? 36 : 10)]).join('');
      const good = base + computeCnpjCheckDigits(base);
      assert.equal(isValidFiscalCnpj(good), cnpjValido(good), good);
      const bad = base + String((Number(good.slice(12)) + 1) % 100).padStart(2, '0');
      assert.equal(isValidFiscalCnpj(bad), cnpjValido(bad), bad);
      const cpf = Array.from({ length: 11 }, () => String(rnd(10))).join('');
      assert.equal(isValidFiscalCpf(cpf), cpfValido(cpf), cpf);
    }
  });

  it('classifica o tipo e exige o tipo esperado pelo cadastro', () => {
    assert.deepEqual(parseFiscalTaxId('111.444.777-35'), { ok: true, kind: 'cpf', value: '11144477735' });
    assert.deepEqual(parseFiscalTaxId('12.ABC.345/01DE-35'), {
      ok: true,
      kind: 'cnpj',
      value: '12ABC34501DE35',
    });
    const pfComCnpj = parseFiscalTaxId('11222333000181', 'cpf');
    assert.equal(pfComCnpj.ok, false);
    assert.match(!pfComCnpj.ok ? pfComCnpj.reason : '', /exige CPF/);
    assert.equal(parseFiscalTaxId('123').ok, false);
    assert.equal(parseFiscalTaxId('').ok, false);
  });
});
