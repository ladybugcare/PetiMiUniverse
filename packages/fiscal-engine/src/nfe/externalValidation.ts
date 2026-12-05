/**
 * NF-e 55 — contratos base e validação de documento externo.
 * Emissão comercial bloqueada na V1 (DP-FISCAL-001 / FISCAL_NFE55_COMMERCIAL_COMPILED_LOCK).
 */

import { checkNonProductionFiscalTarget } from '@petimi/fiscal-contracts';

export type ExternalNfeValidationLevel =
  | 'structural'
  | 'signature_and_protocol'
  | 'business_crosscheck';

export type ExternalNfeValidationInput = {
  accessKey: string;
  xml?: string | null;
  expectedClinicCnpjRoot?: string | null;
  level: ExternalNfeValidationLevel;
};

export type ExternalNfeValidationResult =
  | { ok: true; level: ExternalNfeValidationLevel; notes: string[] }
  | { ok: false; level: ExternalNfeValidationLevel; code: string; message: string };

const ACCESS_KEY_RE = /^\d{44}$/;

/**
 * Validação em 3 níveis de NF-e 55 externa (POP-01..POP-11).
 * Não emite NF-e comercial; apenas analisa artefatos fornecidos.
 */
export function validateExternalNfeDocument(
  input: ExternalNfeValidationInput,
): ExternalNfeValidationResult {
  const commercial = checkNonProductionFiscalTarget({
    tpAmb: 2,
    environment: 'homologation',
    model: 'nfe',
    commercialOperation: true,
  });
  if (commercial.allowed) {
    // Defesa: o lock compilado deve sempre negar commercialOperation=true
    return {
      ok: false,
      level: input.level,
      code: 'NFE55_COMMERCIAL_UNEXPECTEDLY_ALLOWED',
      message: 'Invariante quebrada: NF-e 55 comercial deveria estar bloqueada.',
    };
  }

  if (!ACCESS_KEY_RE.test(input.accessKey.trim())) {
    return {
      ok: false,
      level: 'structural',
      code: 'INVALID_ACCESS_KEY',
      message: 'Chave de acesso NF-e deve conter 44 dígitos.',
    };
  }

  const notes: string[] = [
    'Emissão comercial de NF-e 55 permanece bloqueada na V1 (DP-FISCAL-001).',
  ];

  if (input.level === 'structural') {
    return { ok: true, level: 'structural', notes };
  }

  if (!input.xml || input.xml.trim().length === 0) {
    return {
      ok: false,
      level: input.level,
      code: 'XML_REQUIRED',
      message: 'XML da NF-e externa é obrigatório para validação de assinatura/protocolo.',
    };
  }

  if (!/<(?:[a-z0-9_]+:)?nfeProc\b/i.test(input.xml) && !/<(?:[a-z0-9_]+:)?NFe\b/i.test(input.xml)) {
    return {
      ok: false,
      level: 'signature_and_protocol',
      code: 'XML_NOT_NFE',
      message: 'XML informado não parece ser NFe/nfeProc.',
    };
  }

  notes.push('Validação criptográfica completa de assinatura SEFAZ fica na Fatia 4/5 com cofre aprovado.');

  if (input.level === 'business_crosscheck' && input.expectedClinicCnpjRoot) {
    const root = input.expectedClinicCnpjRoot.replace(/\D+/g, '').slice(0, 8);
    if (root.length === 8 && !input.xml.includes(root)) {
      return {
        ok: false,
        level: 'business_crosscheck',
        code: 'CNPJ_ROOT_MISMATCH',
        message: 'Raiz de CNPJ esperada não encontrada no XML externo.',
      };
    }
  }

  return { ok: true, level: input.level, notes };
}

export function assertNfe55CommercialBlocked(): void {
  const res = checkNonProductionFiscalTarget({
    tpAmb: 2,
    environment: 'homologation',
    model: 'nfe',
    commercialOperation: true,
  });
  if (res.allowed) {
    throw new Error('NF-e 55 comercial deveria estar bloqueada (lock compilado).');
  }
}
