import { isValidCnpj, isValidCpf, normalizeBrTaxId } from '../../utils/brTaxId';

export type GuardianClientKind = 'individual' | 'company';

export type GuardianTaxIdDecision =
  | { ok: true; taxId: string | null }
  | { ok: false; message: string };

function emptyToNull(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Resolve o documento do tutor conforme tipo de cliente e a preferência da clínica.
 * PJ sempre exige CNPJ válido. PF segue `guardianCpfRequired`.
 * Documento preenchido sempre valida dígito verificador — não há modo “aceitar inválido”.
 */
export function resolveGuardianTaxId(opts: {
  clientKind: GuardianClientKind;
  taxIdRaw: string | null | undefined;
  guardianCpfRequired: boolean;
}): GuardianTaxIdDecision {
  const raw = emptyToNull(opts.taxIdRaw);
  const isCompany = opts.clientKind === 'company';

  if (!raw) {
    if (isCompany) {
      return { ok: false, message: 'CNPJ é obrigatório' };
    }
    if (opts.guardianCpfRequired) {
      return { ok: false, message: 'CPF é obrigatório' };
    }
    return { ok: true, taxId: null };
  }

  if (raw.length > 32) {
    return { ok: false, message: 'CPF/CNPJ muito longo' };
  }

  const normalized = normalizeBrTaxId(raw);
  if (isCompany) {
    if (!isValidCnpj(normalized)) {
      return { ok: false, message: 'CNPJ inválido' };
    }
    return { ok: true, taxId: normalized };
  }

  if (!isValidCpf(normalized)) {
    if (normalized.length === 14 && isValidCnpj(normalized)) {
      return { ok: false, message: 'Cadastro de pessoa física exige CPF' };
    }
    return { ok: false, message: 'CPF inválido' };
  }
  return { ok: true, taxId: normalized };
}
