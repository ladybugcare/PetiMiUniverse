import { formatBrPhoneDisplay } from '../../utils/formatBrPhone';
import { formatBrTaxIdDisplay } from '../../utils/formatBrTaxId';

export type EncounterHeaderGuardian = {
  id: string;
  full_name: string;
  phone?: string | null;
  email?: string | null;
  tax_id?: string | null;
  client_kind?: string | null;
};

export type EncounterIdentityField = {
  key: 'microchip' | 'tax_id' | 'phone' | 'email';
  label: string;
  display: string;
  /** Valor colocado na área de transferência. */
  copyValue: string | null;
};

function digitsOrRaw(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  return digits || raw;
}

export function microchipIdentityField(microchip: string | null | undefined): EncounterIdentityField | null {
  const value = microchip?.trim() || '';
  if (!value) return null;
  return {
    key: 'microchip',
    label: 'Microchip',
    display: value,
    copyValue: value,
  };
}

export function tutorIdentityFields(guardian: EncounterHeaderGuardian | null | undefined): EncounterIdentityField[] {
  if (!guardian) return [];

  const taxRaw = guardian.tax_id?.trim() || '';
  const phoneRaw = guardian.phone?.trim() || '';
  const emailRaw = guardian.email?.trim() || '';
  const taxDigits = taxRaw.replace(/\D/g, '');
  const taxLabel = guardian.client_kind === 'company' || taxDigits.length > 11 ? 'CNPJ' : 'CPF';

  return [
    {
      key: 'tax_id',
      label: taxLabel,
      display: taxRaw ? formatBrTaxIdDisplay(taxRaw) : '—',
      copyValue: taxRaw ? digitsOrRaw(taxRaw) : null,
    },
    {
      key: 'phone',
      label: 'Telefone',
      display: phoneRaw ? formatBrPhoneDisplay(phoneRaw) : '—',
      copyValue: phoneRaw ? digitsOrRaw(phoneRaw) : null,
    },
    {
      key: 'email',
      label: 'E-mail',
      display: emailRaw || '—',
      copyValue: emailRaw || null,
    },
  ];
}
