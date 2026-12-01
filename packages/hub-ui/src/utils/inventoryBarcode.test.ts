import { describe, expect, it } from 'vitest';
import {
  INVENTORY_BARCODE_INVALID_EAN,
  classifyInventoryBarcode,
  inventoryBarcodeFieldHint,
  inventoryBarcodeKindLabel,
} from './inventoryBarcode';

describe('classifyInventoryBarcode', () => {
  it('reconhece EAN válido e SKU externo de 11 dígitos', () => {
    expect(classifyInventoryBarcode('7891000000007')).toEqual({
      ok: true,
      kind: 'ean',
      value: '7891000000007',
    });
    expect(classifyInventoryBarcode('15457474586')).toEqual({
      ok: true,
      kind: 'external',
      value: '15457474586',
    });
  });

  it('não promove EAN com dígito errado a SKU externo', () => {
    expect(classifyInventoryBarcode('7891000000008')).toEqual({
      ok: false,
      error: INVENTORY_BARCODE_INVALID_EAN,
    });
  });
});

describe('inventoryBarcodeFieldHint', () => {
  it('explica o tipo reconhecido e o leitor parado no campo vazio', () => {
    expect(inventoryBarcodeFieldHint('').text).toBe('Leitor USB: foque aqui e escaneie.');
    expect(inventoryBarcodeFieldHint('7891000000007').text).toBe('Reconhecido como EAN.');
    expect(inventoryBarcodeFieldHint('15457474586').text).toBe('Reconhecido como SKU externo.');
    expect(inventoryBarcodeFieldHint('7891000000008').tone).toBe('error');
  });
});

describe('inventoryBarcodeKindLabel', () => {
  it('rotula o código já gravado', () => {
    expect(inventoryBarcodeKindLabel('7891000000007')).toBe('EAN');
    expect(inventoryBarcodeKindLabel('15457474586')).toBe('SKU externo');
    expect(inventoryBarcodeKindLabel(null)).toBeNull();
  });
});
