import {
  INVENTORY_BARCODE_INVALID,
  INVENTORY_BARCODE_INVALID_EAN,
  classifyInventoryBarcode,
  parseOptionalBarcode,
} from '../inventoryEan';

describe('classifyInventoryBarcode', () => {
  it('reconhece EAN-13 e EAN-8 com dígito verificador válido', () => {
    expect(classifyInventoryBarcode('7891000000007')).toEqual({
      ok: true,
      kind: 'ean',
      value: '7891000000007',
    });
    expect(classifyInventoryBarcode('12345670')).toEqual({
      ok: true,
      kind: 'ean',
      value: '12345670',
    });
  });

  it('recusa EAN com dígito verificador inválido', () => {
    expect(classifyInventoryBarcode('7891000000008')).toEqual({
      ok: false,
      error: INVENTORY_BARCODE_INVALID_EAN,
    });
    expect(classifyInventoryBarcode('12345671')).toEqual({
      ok: false,
      error: INVENTORY_BARCODE_INVALID_EAN,
    });
  });

  it('trata código numérico de outro tamanho como SKU externo', () => {
    expect(classifyInventoryBarcode('15457474586')).toEqual({
      ok: true,
      kind: 'external',
      value: '15457474586',
    });
    expect(classifyInventoryBarcode('1545 7474 586')).toEqual({
      ok: true,
      kind: 'external',
      value: '15457474586',
    });
  });

  it('trata código com letras como SKU externo', () => {
    expect(classifyInventoryBarcode('LOT-154574')).toEqual({
      ok: true,
      kind: 'external',
      value: 'LOT-154574',
    });
  });

  it('recusa código vazio ou com caractere inválido', () => {
    expect(classifyInventoryBarcode('   ')).toEqual({ ok: false, error: INVENTORY_BARCODE_INVALID });
    expect(classifyInventoryBarcode('1545@586')).toEqual({ ok: false, error: INVENTORY_BARCODE_INVALID });
  });
});

describe('parseOptionalBarcode', () => {
  it('devolve null quando vazio', () => {
    expect(parseOptionalBarcode(null)).toBeNull();
    expect(parseOptionalBarcode('  ')).toBeNull();
  });

  it('normaliza SKU externo e lança no EAN inválido', () => {
    expect(parseOptionalBarcode('15457474586')).toBe('15457474586');
    expect(() => parseOptionalBarcode('7891000000008')).toThrow(INVENTORY_BARCODE_INVALID_EAN);
  });
});
