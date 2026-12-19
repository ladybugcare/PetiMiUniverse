import { describe, expect, it } from 'vitest';
import {
  guardianTaxIdFieldLabel,
  isGuardianTaxIdRequired,
  phonesMatch,
  validateGuardianTaxIdInput,
} from './guardianTaxIdUi';

describe('guardianTaxIdUi', () => {
  it('PJ sempre exige documento', () => {
    expect(isGuardianTaxIdRequired('company', false)).toBe(true);
    expect(guardianTaxIdFieldLabel('company', false)).toBe('CNPJ *');
  });

  it('PF segue a configuração da clínica', () => {
    expect(isGuardianTaxIdRequired('individual', true)).toBe(true);
    expect(isGuardianTaxIdRequired('individual', false)).toBe(false);
    expect(guardianTaxIdFieldLabel('individual', false)).toBe('CPF');
  });

  it('vazio só passa para PF opcional', () => {
    expect(
      validateGuardianTaxIdInput({
        clientKind: 'individual',
        taxId: '',
        guardianCpfRequired: false,
      }),
    ).toBeNull();
    expect(
      validateGuardianTaxIdInput({
        clientKind: 'individual',
        taxId: '',
        guardianCpfRequired: true,
      }),
    ).toBe('Informe o CPF.');
  });

  it('preenchido inválido bloqueia mesmo com CPF opcional', () => {
    expect(
      validateGuardianTaxIdInput({
        clientKind: 'individual',
        taxId: '111.111.111-11',
        guardianCpfRequired: false,
      }),
    ).toBe('CPF inválido.');
  });

  it('phonesMatch compara só dígitos', () => {
    expect(phonesMatch('(11) 98888-7777', '11988887777')).toBe(true);
    expect(phonesMatch('11988887777', '11988887776')).toBe(false);
  });
});
