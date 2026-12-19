import { isValidBrCnpj, isValidBrCpf } from './formatBrTaxId';

export type GuardianTaxIdClientKind = 'individual' | 'company';

export function isGuardianTaxIdRequired(
  clientKind: GuardianTaxIdClientKind,
  guardianCpfRequired: boolean,
): boolean {
  if (clientKind === 'company') return true;
  return guardianCpfRequired;
}

export function guardianTaxIdFieldLabel(
  clientKind: GuardianTaxIdClientKind,
  guardianCpfRequired: boolean,
): string {
  const required = isGuardianTaxIdRequired(clientKind, guardianCpfRequired);
  if (clientKind === 'company') return required ? 'CNPJ *' : 'CNPJ';
  return required ? 'CPF *' : 'CPF';
}

export function guardianTaxIdRequiredMessage(clientKind: GuardianTaxIdClientKind): string {
  return clientKind === 'company' ? 'Informe o CNPJ.' : 'Informe o CPF.';
}

/** Mensagem de erro ou `null` se o documento estiver ok para salvar. */
export function validateGuardianTaxIdInput(opts: {
  clientKind: GuardianTaxIdClientKind;
  taxId: string;
  guardianCpfRequired: boolean;
}): string | null {
  const raw = opts.taxId.trim();
  const required = isGuardianTaxIdRequired(opts.clientKind, opts.guardianCpfRequired);
  if (!raw) {
    return required ? guardianTaxIdRequiredMessage(opts.clientKind) : null;
  }
  if (opts.clientKind === 'company') {
    return isValidBrCnpj(raw) ? null : 'CNPJ inválido.';
  }
  return isValidBrCpf(raw) ? null : 'CPF inválido.';
}

export function phonesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const da = String(a ?? '').replace(/\D/g, '');
  const db = String(b ?? '').replace(/\D/g, '');
  if (da.length < 10 || db.length < 10) return false;
  return da === db;
}

export function taxIdsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const da = String(a ?? '').replace(/\D/g, '');
  const db = String(b ?? '').replace(/\D/g, '');
  if (!da || !db) return false;
  return da === db;
}
