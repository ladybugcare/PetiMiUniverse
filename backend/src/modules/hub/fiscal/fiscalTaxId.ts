/**
 * Classificação de CPF/CNPJ para o tomador de documentos fiscais.
 * O algoritmo (inclusive CNPJ alfanumérico) é o de utils/brTaxId, o mesmo do cadastro de clientes.
 */

import {
  isValidCnpj as isValidFiscalCnpj,
  isValidCpf as isValidFiscalCpf,
  normalizeBrTaxId as normalizeFiscalTaxId,
} from '../../../utils/brTaxId';

export type FiscalTaxIdKind = 'cpf' | 'cnpj';

export type FiscalTaxIdResult =
  | { ok: true; kind: FiscalTaxIdKind; value: string }
  | { ok: false; reason: string };

export {
  computeCnpjCheckDigits,
  isValidCnpj as isValidFiscalCnpj,
  isValidCpf as isValidFiscalCpf,
  normalizeBrTaxId as normalizeFiscalTaxId,
} from '../../../utils/brTaxId';

/** Classifica e valida um documento de pessoa (tomador). */
export function parseFiscalTaxId(
  raw: string | null | undefined,
  expected?: FiscalTaxIdKind,
): FiscalTaxIdResult {
  const v = normalizeFiscalTaxId(raw);
  if (!v) return { ok: false, reason: 'documento (CPF/CNPJ) não informado' };
  const kind: FiscalTaxIdKind | null = /^\d{11}$/.test(v)
    ? 'cpf'
    : v.length === 14
      ? 'cnpj'
      : null;
  if (!kind) {
    return { ok: false, reason: 'documento deve ser CPF (11 dígitos) ou CNPJ (14 caracteres)' };
  }
  if (expected && kind !== expected) {
    return {
      ok: false,
      reason:
        expected === 'cpf'
          ? 'cadastro de pessoa física exige CPF, mas o documento informado é um CNPJ'
          : 'cadastro de pessoa jurídica exige CNPJ, mas o documento informado é um CPF',
    };
  }
  const valid = kind === 'cpf' ? isValidFiscalCpf(v) : isValidFiscalCnpj(v);
  if (!valid) {
    return {
      ok: false,
      reason: kind === 'cpf' ? 'CPF com dígito verificador inválido' : 'CNPJ com dígito verificador inválido',
    };
  }
  return { ok: true, kind, value: v };
}
