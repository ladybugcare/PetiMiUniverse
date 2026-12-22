import { describe, expect, it } from 'vitest';
import { microchipIdentityField, tutorIdentityFields } from './encounterHeaderIdentity';

describe('microchipIdentityField', () => {
  it('mostra o microchip quando o pet tem o número cadastrado', () => {
    expect(microchipIdentityField(' 985112004567890 ')).toEqual({
      key: 'microchip',
      label: 'Microchip',
      display: '985112004567890',
      copyValue: '985112004567890',
    });
  });

  it('omite o microchip quando o pet não tem o número', () => {
    expect(microchipIdentityField(null)).toBeNull();
    expect(microchipIdentityField('   ')).toBeNull();
  });
});

describe('tutorIdentityFields', () => {
  it('lista CPF, telefone e e-mail formatados e copia só os dígitos dos números', () => {
    expect(
      tutorIdentityFields({
        id: 'g1',
        full_name: 'Wendy Martins',
        tax_id: '12345678909',
        phone: '11988887777',
        email: 'wendy@example.com',
        client_kind: 'individual',
      }),
    ).toEqual([
      { key: 'tax_id', label: 'CPF', display: '123.456.789-09', copyValue: '12345678909' },
      { key: 'phone', label: 'Telefone', display: '(11) 98888-7777', copyValue: '11988887777' },
      { key: 'email', label: 'E-mail', display: 'wendy@example.com', copyValue: 'wendy@example.com' },
    ]);
  });

  it('usa CNPJ para cliente empresa', () => {
    const [tax] = tutorIdentityFields({
      id: 'g2',
      full_name: 'Empresa',
      tax_id: '12345678000195',
      client_kind: 'company',
    });
    expect(tax.label).toBe('CNPJ');
    expect(tax.display).toBe('12.345.678/0001-95');
    expect(tax.copyValue).toBe('12345678000195');
  });

  it('mostra travessão e não oferece cópia quando o dado não está cadastrado', () => {
    const fields = tutorIdentityFields({ id: 'g3', full_name: 'Sem dados' });
    expect(fields.map((f) => [f.label, f.display, f.copyValue])).toEqual([
      ['CPF', '—', null],
      ['Telefone', '—', null],
      ['E-mail', '—', null],
    ]);
  });
});
