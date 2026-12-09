import { describe, expect, it } from 'vitest';
import { fiscalTaxIdKind, formatFiscalCnpj, formatFiscalTaxIdInput, normalizeFiscalTaxId } from './fiscalUiLabels';

describe('fiscalTaxIdKind', () => {
  it('aceita CPF e CNPJ numérico com dígitos verificadores corretos', () => {
    expect(fiscalTaxIdKind('529.982.247-25')).toBe('cpf');
    expect(fiscalTaxIdKind('11.222.333/0001-81')).toBe('cnpj');
  });

  it('aceita CNPJ alfanumérico e recusa DV errado', () => {
    expect(fiscalTaxIdKind('12.ABC.345/01DE-35')).toBe('cnpj');
    expect(fiscalTaxIdKind('12abc34501de35')).toBe('cnpj');
    expect(fiscalTaxIdKind('12ABC34501DE36')).toBeNull();
  });

  it('recusa sequências repetidas e tamanhos inválidos', () => {
    expect(fiscalTaxIdKind('111.111.111-11')).toBeNull();
    expect(fiscalTaxIdKind('00000000000000')).toBeNull();
    expect(fiscalTaxIdKind('1234')).toBeNull();
  });
});

describe('máscaras', () => {
  it('formata CNPJ alfanumérico sem descartar letras', () => {
    expect(normalizeFiscalTaxId('12.abc.345/01de-35')).toBe('12ABC34501DE35');
    expect(formatFiscalCnpj('12ABC34501DE35')).toBe('12.ABC.345/01DE-35');
  });

  it('não deixa separadores soltos durante a digitação', () => {
    expect(formatFiscalTaxIdInput('12A')).toBe('12.A');
    expect(formatFiscalTaxIdInput('12ABC')).toBe('12.ABC');
    expect(formatFiscalTaxIdInput('12ABC345')).toBe('12.ABC.345');
    expect(formatFiscalTaxIdInput('12ABC34501DE')).toBe('12.ABC.345/01DE');
    expect(formatFiscalTaxIdInput('12ABC34501DE35')).toBe('12.ABC.345/01DE-35');
    expect(formatFiscalTaxIdInput('52998224725')).toBe('529.982.247-25');
  });
});
