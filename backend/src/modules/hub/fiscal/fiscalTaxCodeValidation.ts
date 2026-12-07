/**
 * Validação de códigos tributários para G-02.
 * Não inventa valores — só verifica se o mínimo do modelo está preenchido.
 */

export type FiscalTargetModel = 'nfse' | 'nfce' | 'external_nfe55';

export type FiscalTaxCodeFields = {
  c_trib_nac?: string | null;
  c_trib_mun?: string | null;
  nbs?: string | null;
  ncm?: string | null;
  cest?: string | null;
  cfop?: string | null;
  csosn?: string | null;
};

function filled(v: string | null | undefined): boolean {
  return Boolean(v && String(v).trim());
}

/** Mínimo obrigatório para marcar has_valid_tax_codes na aprovação. */
export function computeHasValidTaxCodes(
  targetModel: FiscalTargetModel | string,
  codes: FiscalTaxCodeFields,
): boolean {
  if (targetModel === 'nfse') {
    return filled(codes.c_trib_nac);
  }
  if (targetModel === 'nfce') {
    return filled(codes.ncm) && filled(codes.cfop) && filled(codes.csosn);
  }
  // external_nfe55: ainda não suportado na UI de homologação Hub
  return false;
}

export function assertCodesReadyForApproval(
  targetModel: FiscalTargetModel | string,
  codes: FiscalTaxCodeFields,
): void {
  if (!computeHasValidTaxCodes(targetModel, codes)) {
    if (targetModel === 'nfse') {
      throw new Error(
        'Não é possível aprovar: informe o código tributário nacional (cTribNac) antes da revisão.',
      );
    }
    if (targetModel === 'nfce') {
      throw new Error(
        'Não é possível aprovar: informe NCM, CFOP e CSOSN antes da revisão.',
      );
    }
    throw new Error('Modelo fiscal sem critérios de códigos definidos para aprovação.');
  }
}
