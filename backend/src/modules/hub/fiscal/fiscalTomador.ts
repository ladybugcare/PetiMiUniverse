import { FiscalBlockedError } from './fiscalBlock';
import { normalizeFiscalTaxId, parseFiscalTaxId, type FiscalTaxIdKind } from './fiscalTaxId';

export type FiscalGuardianRecord = {
  id: string;
  client_kind: string | null;
  full_name: string | null;
  legal_name: string | null;
  tax_id: string | null;
};

export type FiscalTomadorInput = {
  hub_guardian_id?: string | null;
  tax_id?: string | null;
  name?: string | null;
};

export type ResolvedFiscalTomador = {
  kind: FiscalTaxIdKind;
  taxId: string;
  name: string;
  hubGuardianId: string | null;
  source: 'guardian' | 'guardian_by_tax_id' | 'informed';
};

export type FiscalTomadorLookup = {
  guardianById(clinicId: string, guardianId: string): Promise<FiscalGuardianRecord | null>;
  guardiansByTaxId(clinicId: string, taxIdVariants: string[]): Promise<FiscalGuardianRecord[]>;
};

/** Formas em que o mesmo documento pode estar gravado no cadastro (com e sem máscara). */
export function taxIdStorageVariants(normalized: string): string[] {
  const v = normalized;
  if (v.length === 11) {
    return [v, `${v.slice(0, 3)}.${v.slice(3, 6)}.${v.slice(6, 9)}-${v.slice(9)}`];
  }
  if (v.length === 14) {
    return [v, `${v.slice(0, 2)}.${v.slice(2, 5)}.${v.slice(5, 8)}/${v.slice(8, 12)}-${v.slice(12)}`];
  }
  return [v];
}

function guardianName(g: FiscalGuardianRecord): string {
  const legal = String(g.legal_name ?? '').trim();
  const full = String(g.full_name ?? '').trim();
  return g.client_kind === 'company' ? legal || full : full || legal;
}

function fromGuardian(
  g: FiscalGuardianRecord,
  source: ResolvedFiscalTomador['source'],
): ResolvedFiscalTomador {
  const expected: FiscalTaxIdKind = g.client_kind === 'company' ? 'cnpj' : 'cpf';
  const parsed = parseFiscalTaxId(g.tax_id, expected);
  if (!parsed.ok) {
    throw new FiscalBlockedError(
      'FISCAL_TOMADOR_DOCUMENT_INVALID',
      `Cadastro do cliente com documento inválido: ${parsed.reason}.`,
      [
        expected === 'cpf'
          ? 'Corrija o CPF no cadastro do tutor (pessoa física) antes de emitir.'
          : 'Corrija o CNPJ no cadastro do cliente empresa (pessoa jurídica) antes de emitir.',
      ],
    );
  }
  const name = guardianName(g);
  if (!name) {
    throw new FiscalBlockedError(
      'FISCAL_TOMADOR_NAME_MISSING',
      'Cadastro do cliente sem nome/razão social.',
      ['Informe o nome (PF) ou a razão social (PJ) no cadastro do cliente.'],
    );
  }
  return { kind: parsed.kind, taxId: parsed.value, name, hubGuardianId: g.id, source };
}

/**
 * Resolve o tomador a partir do cadastro existente (preferência) ou do
 * documento informado. PF exige CPF e PJ exige CNPJ (numérico ou alfanumérico).
 */
export async function resolveFiscalTomador(
  clinicId: string,
  input: FiscalTomadorInput | null | undefined,
  lookup: FiscalTomadorLookup,
): Promise<ResolvedFiscalTomador> {
  const guardianId = String(input?.hub_guardian_id ?? '').trim();
  if (guardianId) {
    const g = await lookup.guardianById(clinicId, guardianId);
    if (!g) {
      throw new FiscalBlockedError(
        'FISCAL_TOMADOR_NOT_FOUND',
        'Cliente não encontrado nesta clínica.',
        ['Selecione um cliente cadastrado na clínica.'],
        404,
      );
    }
    return fromGuardian(g, 'guardian');
  }

  const raw = normalizeFiscalTaxId(input?.tax_id);
  const parsed = parseFiscalTaxId(raw);
  if (!parsed.ok) {
    throw new FiscalBlockedError(
      'FISCAL_TOMADOR_DOCUMENT_INVALID',
      `Tomador inválido: ${parsed.reason}.`,
      ['Selecione o cliente cadastrado ou informe CPF (pessoa física) ou CNPJ (pessoa jurídica) válido.'],
    );
  }

  const matches = await lookup.guardiansByTaxId(clinicId, taxIdStorageVariants(parsed.value));
  if (matches.length === 1) {
    return fromGuardian(matches[0]!, 'guardian_by_tax_id');
  }
  if (matches.length > 1) {
    throw new FiscalBlockedError(
      'FISCAL_TOMADOR_AMBIGUOUS',
      'Há mais de um cliente cadastrado com este documento.',
      ['Selecione o cliente correto pelo cadastro em vez de digitar o documento.'],
      409,
    );
  }

  const name = String(input?.name ?? '').trim();
  if (!name) {
    throw new FiscalBlockedError(
      'FISCAL_TOMADOR_NAME_MISSING',
      'Informe o nome do tomador.',
      [parsed.kind === 'cpf' ? 'Informe o nome completo da pessoa física.' : 'Informe a razão social da empresa.'],
    );
  }
  return { kind: parsed.kind, taxId: parsed.value, name, hubGuardianId: null, source: 'informed' };
}

/** Grupo `toma` da DPS: CPF para PF, CNPJ para PJ. */
export function tomadorToDps(t: ResolvedFiscalTomador): { CPF: string; xNome: string } | { CNPJ: string; xNome: string } {
  return t.kind === 'cpf' ? { CPF: t.taxId, xNome: t.name } : { CNPJ: t.taxId, xNome: t.name };
}
