import { describe, expect, it } from 'vitest';
import { formatPublicClinicAddress } from './hubPublicClinicContact';

describe('formatPublicClinicAddress', () => {
  it('monta rua, cidade e UF', () => {
    expect(
      formatPublicClinicAddress({
        address: 'Rua das Flores, 100',
        city: 'São Paulo',
        state: 'SP',
      }),
    ).toBe('Rua das Flores, 100, São Paulo — SP');
  });

  it('funciona só com cidade/UF', () => {
    expect(formatPublicClinicAddress({ city: 'Campinas', state: 'SP' })).toBe('Campinas — SP');
  });

  it('retorna null sem dados', () => {
    expect(formatPublicClinicAddress({})).toBeNull();
    expect(formatPublicClinicAddress(null)).toBeNull();
  });
});
