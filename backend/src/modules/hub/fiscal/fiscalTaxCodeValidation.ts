/**
 * Validação de códigos tributários de uma versão de perfil.
 * Não inventa valores: verifica presença e formato oficial. As mesmas regras
 * são aplicadas pelo trigger trg_fiscal_tax_profile_version_guard (migration 206).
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
  pis_cst?: string | null;
  cofins_cst?: string | null;
  /** tribISSQN: 1 operação tributável, 2 imunidade, 3 exportação, 4 não incidência. */
  iss_trib_issqn?: number | string | null;
  /** tpRetISSQN: 1 não retido, 2 retido pelo tomador, 3 retido pelo intermediário. */
  iss_tp_ret_issqn?: number | string | null;
  /** pAliq (%): opcional; quando informado, entre 0 (exclusivo) e 5. */
  iss_p_aliq?: number | string | null;
};

function text(v: string | null | undefined): string {
  return v == null ? '' : String(v).trim();
}

function present(v: unknown): boolean {
  return v !== null && v !== undefined && String(v).trim() !== '';
}

function intIn(v: unknown, min: number, max: number): boolean {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max;
}

/** Problemas que impedem a aprovação; lista vazia = versão aprovável. */
export function listTaxCodeProblems(
  targetModel: FiscalTargetModel | string,
  codes: FiscalTaxCodeFields,
): string[] {
  const problems: string[] = [];
  if (targetModel === 'nfse') {
    const ctn = text(codes.c_trib_nac);
    if (!/^\d{6}$/.test(ctn)) {
      problems.push(
        ctn
          ? `cTribNac "${ctn}" inválido: deve ter 6 dígitos (item + subitem + desdobro da LC 116)`
          : 'informe o código tributário nacional (cTribNac, 6 dígitos)',
      );
    }
    const ctm = text(codes.c_trib_mun);
    if (ctm && !/^\d{3}$/.test(ctm)) problems.push('cTribMun deve ter 3 dígitos');
    const nbs = text(codes.nbs);
    if (nbs && !/^\d{9}$/.test(nbs)) problems.push('NBS deve ter 9 dígitos');
    if (!present(codes.iss_trib_issqn)) {
      problems.push('informe a tributação do ISSQN (tribISSQN)');
    } else if (!intIn(codes.iss_trib_issqn, 1, 4)) {
      problems.push('tribISSQN deve ser 1, 2, 3 ou 4');
    }
    if (!present(codes.iss_tp_ret_issqn)) {
      problems.push('informe a retenção do ISSQN (tpRetISSQN)');
    } else if (!intIn(codes.iss_tp_ret_issqn, 1, 3)) {
      problems.push('tpRetISSQN deve ser 1, 2 ou 3');
    }
    if (present(codes.iss_p_aliq)) {
      const aliq = Number(codes.iss_p_aliq);
      if (!Number.isFinite(aliq) || aliq <= 0 || aliq > 5) {
        problems.push('alíquota do ISS (pAliq) deve ser maior que 0 e no máximo 5%');
      }
    }
  } else if (targetModel === 'nfce') {
    if (!/^\d{8}$/.test(text(codes.ncm))) problems.push('NCM deve ter 8 dígitos');
    if (!/^[5-7]\d{3}$/.test(text(codes.cfop))) {
      problems.push('CFOP de saída deve ter 4 dígitos iniciando em 5, 6 ou 7');
    }
    if (!/^\d{3}$/.test(text(codes.csosn))) problems.push('CSOSN deve ter 3 dígitos');
    const cest = text(codes.cest);
    if (cest && !/^\d{7}$/.test(cest)) problems.push('CEST deve ter 7 dígitos');
  } else if (targetModel === 'external_nfe55') {
    problems.push('NF-e 55 não é emitida pelo Hub; perfis desse modelo não são aprovados aqui');
  } else {
    problems.push('perfil tributário sem modelo conhecido');
  }
  const cstPis = text(codes.pis_cst);
  if (cstPis && !/^\d{2}$/.test(cstPis)) problems.push('CST PIS deve ter 2 dígitos');
  const cstCofins = text(codes.cofins_cst);
  if (cstCofins && !/^\d{2}$/.test(cstCofins)) problems.push('CST COFINS deve ter 2 dígitos');
  return problems;
}

/** Códigos presentes e no formato oficial do modelo (aprovável). */
export function computeHasValidTaxCodes(
  targetModel: FiscalTargetModel | string,
  codes: FiscalTaxCodeFields,
): boolean {
  return listTaxCodeProblems(targetModel, codes).length === 0;
}

export function assertCodesReadyForApproval(
  targetModel: FiscalTargetModel | string,
  codes: FiscalTaxCodeFields,
): void {
  const problems = listTaxCodeProblems(targetModel, codes);
  if (problems.length > 0) {
    throw new Error(`Não é possível aprovar: ${problems.join('; ')}.`);
  }
}
