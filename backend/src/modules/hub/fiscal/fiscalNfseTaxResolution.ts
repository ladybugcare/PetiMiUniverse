/**
 * Resolve a DPS (NFS-e Nacional, leiaute 20261124) a partir de dados aprovados:
 * cadastro do emitente + configuração tributária aprovada + versão aprovada do
 * perfil + contexto da operação (tomador, itens, valores, substituição).
 *
 * Não há constante tributária: dado desconhecido bloqueia com orientação.
 */

import { FiscalBlockedError } from './fiscalBlock';
import { listTaxCodeProblems } from './fiscalTaxCodeValidation';
import { tomadorToDps, type ResolvedFiscalTomador } from './fiscalTomador';

export type NfseEmitterForDps = {
  cnpj: string;
  im: string | null;
  legal_name: string;
  tax_regime: string | null;
  address_cmun: string | null;
};

export type NfseApprovedEmitterConfig = {
  id: string;
  approval_status: string;
  environment: string;
  nfse_serie: string | null;
  nfse_op_simp_nac: number | null;
  nfse_reg_ap_trib_sn: number | null;
  nfse_reg_esp_trib: number | null;
  nfse_tot_trib_mode: string | null;
  nfse_p_tot_trib_sn: number | string | null;
  nfse_p_tot_trib_fed: number | string | null;
  nfse_p_tot_trib_est: number | string | null;
  nfse_p_tot_trib_mun: number | string | null;
};

export type NfseApprovedProfileVersion = {
  id: string;
  approval_status: string;
  has_valid_tax_codes: boolean;
  c_trib_nac: string | null;
  c_trib_mun: string | null;
  nbs: string | null;
  iss_trib_issqn: number | null;
  iss_tp_ret_issqn: number | null;
  iss_p_aliq: number | string | null;
};

export type NfseDocumentLine = {
  description: string;
  /** Quantidade em unidades (inteiro ou decimal), apenas para a descrição do serviço. */
  quantity: number;
  grossCents: number;
  discountCents: number;
  profileVersion: NfseApprovedProfileVersion | null;
};

export type NfseSubstitutionContext = {
  /** Chave de acesso (50) da NFS-e autorizada a ser substituída. */
  chSubstda: string;
  cMotivo: '01' | '02' | '03' | '04' | '05' | '99';
  xMotivo?: string;
};

export type ResolveNfseDpsInput = {
  emitter: NfseEmitterForDps;
  config: NfseApprovedEmitterConfig | null;
  tomador: ResolvedFiscalTomador;
  lines: NfseDocumentLine[];
  serie: string;
  nDPS: string | number;
  /** Município da prestação; padrão: município do estabelecimento emitente. */
  serviceLocationCMun?: string | null;
  substitution?: NfseSubstitutionContext | null;
};

/** Forma estrutural de `DadosDps20261124` (o tipo ESM do motor não é importável no CJS). */
export type NfseDpsData = {
  serie: string;
  nDPS: string;
  cLocEmi: string;
  finNFSe: '0';
  indDest: '0';
  substituicao?: { chSubstda: string; cMotivo: string; xMotivo?: string };
  prestador: {
    CNPJ: string;
    IM?: string;
    regTrib: { opSimpNac: '1' | '2' | '3'; regApTribSN?: '1' | '2' | '3'; regEspTrib: string };
  };
  tomador: { CPF: string; xNome: string } | { CNPJ: string; xNome: string };
  servico: {
    local: { cLocPrestacao: string };
    cTribNac: string;
    cTribMun?: string;
    cNBS?: string;
    xDescServ: string;
  };
  valores: { vServ: string; vDescIncond?: string };
  tributacao: {
    issqn: { tribISSQN: '1' | '4'; tpRetISSQN: '1' | '2'; pAliq?: string };
    totTrib:
      | { pTotTribSN: string }
      | { pTotTrib: { pTotTribFed: string; pTotTribEst: string; pTotTribMun: string } }
      | { indTotTrib: '0' };
  };
};

export const EMITTER_REGIME_TO_OP_SIMP_NAC: Record<string, 1 | 2 | 3> = {
  normal: 1,
  simples_mei: 2,
  simples_me_epp: 3,
};

function cents(v: number): string {
  return `${Math.floor(v / 100)}.${String(v % 100).padStart(2, '0')}`;
}

function percent(v: number | string | null | undefined): string | null {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return n.toFixed(2);
}

function quantityLabel(q: number): string {
  return Number.isInteger(q) ? String(q) : q.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

function sameCodes(a: NfseApprovedProfileVersion, b: NfseApprovedProfileVersion): boolean {
  return (
    a.c_trib_nac === b.c_trib_nac &&
    (a.c_trib_mun ?? null) === (b.c_trib_mun ?? null) &&
    (a.nbs ?? null) === (b.nbs ?? null) &&
    Number(a.iss_trib_issqn) === Number(b.iss_trib_issqn) &&
    Number(a.iss_tp_ret_issqn) === Number(b.iss_tp_ret_issqn) &&
    percent(a.iss_p_aliq) === percent(b.iss_p_aliq)
  );
}

export function resolveNfseDps(input: ResolveNfseDpsInput): NfseDpsData {
  const actions: string[] = [];
  const problems: string[] = [];
  const block = (problem: string, action: string) => {
    problems.push(problem);
    actions.push(action);
  };

  const { emitter, config } = input;
  const cnpj = String(emitter.cnpj ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  const cMun = String(emitter.address_cmun ?? '').replace(/\D+/g, '');
  if (cnpj.length !== 14) block('CNPJ do emitente inválido', 'Corrija o CNPJ no cadastro do emitente.');
  if (cMun.length !== 7) {
    block('município (IBGE) do emitente ausente', 'Informe o código IBGE do município no cadastro do emitente.');
  }

  const expectedOp = EMITTER_REGIME_TO_OP_SIMP_NAC[String(emitter.tax_regime ?? '')];
  if (!expectedOp) {
    block(
      'regime tributário do emitente desconhecido',
      'Cadastre o regime tributário do emitente (não optante, MEI ou ME/EPP) com a contabilidade.',
    );
  }

  if (!config || config.approval_status !== 'approved' || config.environment !== 'homologation') {
    block(
      'emitente sem configuração tributária aprovada para homologação',
      'Aprove a configuração tributária do emitente (regime na DPS, regime especial e total de tributos).',
    );
  }

  let regTrib: NfseDpsData['prestador']['regTrib'] | null = null;
  let totTrib: NfseDpsData['tributacao']['totTrib'] | null = null;
  if (config && config.approval_status === 'approved') {
    const op = Number(config.nfse_op_simp_nac);
    if (expectedOp && op !== expectedOp) {
      block(
        `configuração aprovada indica opSimpNac=${op}, mas o regime atual do emitente é ${emitter.tax_regime}`,
        'O regime do emitente mudou: aprove uma nova versão da configuração tributária.',
      );
    }
    if (String(config.nfse_serie ?? '') !== String(input.serie)) {
      block('série do documento difere da configuração aprovada', 'Reprocesse o pedido com a configuração vigente.');
    }
    if (config.nfse_reg_esp_trib === null || config.nfse_reg_esp_trib === undefined) {
      block('regime especial de tributação não configurado', 'Informe o regEspTrib na configuração do emitente.');
    }
    if (op === 3 && !config.nfse_reg_ap_trib_sn) {
      block('regime de apuração do Simples ausente', 'Informe o regApTribSN na configuração do emitente (ME/EPP).');
    }
    if (op >= 1 && op <= 3) {
      regTrib = {
        opSimpNac: String(op) as '1' | '2' | '3',
        ...(op === 3 && config.nfse_reg_ap_trib_sn
          ? { regApTribSN: String(config.nfse_reg_ap_trib_sn) as '1' | '2' | '3' }
          : {}),
        regEspTrib: String(config.nfse_reg_esp_trib ?? ''),
      };
    }

    const mode = config.nfse_tot_trib_mode;
    if (mode === 'p_tot_trib_sn' && op === 3) {
      const p = percent(config.nfse_p_tot_trib_sn);
      if (p === null) block('pTotTribSN não configurado', 'Informe o percentual do Simples (pTotTribSN) na configuração.');
      else totTrib = { pTotTribSN: p };
    } else if (mode === 'p_tot_trib' && (op === 1 || op === 2)) {
      const fed = percent(config.nfse_p_tot_trib_fed);
      const est = percent(config.nfse_p_tot_trib_est);
      const mun = percent(config.nfse_p_tot_trib_mun);
      if (fed === null || est === null || mun === null) {
        block('pTotTrib incompleto', 'Informe os percentuais federal, estadual e municipal na configuração.');
      } else {
        totTrib = { pTotTrib: { pTotTribFed: fed, pTotTribEst: est, pTotTribMun: mun } };
      }
    } else if (mode === 'ind_tot_trib_zero' && op === 2) {
      totTrib = { indTotTrib: '0' };
    } else {
      block(
        `forma de informar o total de tributos (${mode ?? 'ausente'}) incompatível com opSimpNac=${op}`,
        'ME/EPP usa pTotTribSN; MEI usa indTotTrib=0 ou pTotTrib; não optante usa pTotTrib (E0710/E0712/E0713).',
      );
    }
  }

  if (input.lines.length === 0) {
    block('documento sem itens', 'Selecione ao menos um serviço.');
  }
  const first = input.lines[0]?.profileVersion ?? null;
  for (const [idx, line] of input.lines.entries()) {
    const pv = line.profileVersion;
    const label = line.description || `item ${idx + 1}`;
    if (!pv || pv.approval_status !== 'approved' || !pv.has_valid_tax_codes) {
      block(
        `${label}: sem perfil tributário aprovado`,
        `Vincule "${label}" a um perfil NFS-e aprovado deste emitente.`,
      );
      continue;
    }
    const codeProblems = listTaxCodeProblems('nfse', pv);
    if (codeProblems.length > 0) {
      block(`${label}: ${codeProblems.join('; ')}`, 'Crie e aprove nova versão do perfil com códigos válidos.');
    }
    if (first && pv !== first && !sameCodes(first, pv)) {
      block(
        `${label}: códigos tributários diferentes dos demais itens`,
        'Serviços com códigos diferentes devem sair em NFS-e separadas (o planejamento divide por perfil).',
      );
    }
    if (!Number.isSafeInteger(line.grossCents) || line.grossCents <= 0) {
      block(`${label}: valor inválido`, 'Revise o valor do item.');
    }
    if (!Number.isSafeInteger(line.discountCents) || line.discountCents < 0 || line.discountCents > line.grossCents) {
      block(`${label}: desconto inválido`, 'O desconto não pode ser negativo nem maior que o valor do item.');
    }
  }

  let issqn: NfseDpsData['tributacao']['issqn'] | null = null;
  if (first) {
    const trib = Number(first.iss_trib_issqn);
    const ret = Number(first.iss_tp_ret_issqn);
    if (trib === 2 || trib === 3) {
      block(
        `tribISSQN=${trib} (${trib === 2 ? 'imunidade' : 'exportação'}) exige dados que o Hub ainda não coleta`,
        'Emita esta operação fora do Hub ou aguarde suporte a imunidade/exportação.',
      );
    }
    if (ret === 3) {
      block(
        'retenção pelo intermediário exige identificar o intermediário',
        'Use retenção 1 (não retido) ou 2 (tomador) conforme orientação contábil.',
      );
    }
    const aliq = percent(first.iss_p_aliq);
    if (aliq !== null && regTrib?.opSimpNac === '1') {
      block(
        'alíquota do ISS informada para emitente não optante (E0617)',
        'Remova a alíquota do perfil: para não optante ela vem do parâmetro municipal.',
      );
    }
    if ((trib === 1 || trib === 4) && (ret === 1 || ret === 2)) {
      issqn = {
        tribISSQN: String(trib) as '1' | '4',
        tpRetISSQN: String(ret) as '1' | '2',
        ...(aliq === null ? {} : { pAliq: aliq }),
      };
    }
  }

  const gross = input.lines.reduce((acc, l) => acc + (Number.isSafeInteger(l.grossCents) ? l.grossCents : 0), 0);
  const discount = input.lines.reduce(
    (acc, l) => acc + (Number.isSafeInteger(l.discountCents) ? l.discountCents : 0),
    0,
  );
  if (gross - discount <= 0) {
    block('valor líquido do documento deve ser positivo', 'Revise valores e descontos.');
  }

  const sub = input.substitution;
  if (sub) {
    if (!/^\d{6}[0-9A-Z]{14}\d{30}$/.test(sub.chSubstda)) {
      block('chave da NFS-e substituída inválida', 'Selecione uma NFS-e autorizada com chave de acesso.');
    }
    const xMotivo = sub.xMotivo?.trim();
    if (sub.cMotivo === '99' && (!xMotivo || xMotivo.length < 15)) {
      block('motivo "outros" exige descrição (mínimo 15 caracteres)', 'Descreva o motivo da substituição.');
    }
  }

  if (problems.length > 0 || !regTrib || !totTrib || !issqn || !first) {
    throw new FiscalBlockedError(
      'FISCAL_TAX_DATA_INCOMPLETE',
      `Emissão bloqueada: ${problems.join('; ') || 'dados tributários incompletos'}.`,
      Array.from(new Set(actions)),
    );
  }

  const xDescServ = input.lines
    .map((l) => (l.quantity !== 1 ? `${quantityLabel(l.quantity)}x ${l.description}` : l.description))
    .join('; ')
    .slice(0, 2000);
  const location = String(input.serviceLocationCMun ?? cMun).replace(/\D+/g, '');

  return {
    serie: String(input.serie),
    nDPS: String(input.nDPS),
    cLocEmi: cMun,
    finNFSe: '0',
    indDest: '0',
    ...(sub
      ? {
          substituicao: {
            chSubstda: sub.chSubstda,
            cMotivo: sub.cMotivo,
            ...(sub.xMotivo?.trim() ? { xMotivo: sub.xMotivo.trim() } : {}),
          },
        }
      : {}),
    prestador: {
      CNPJ: cnpj,
      ...(emitter.im?.trim() ? { IM: emitter.im.trim() } : {}),
      regTrib,
    },
    tomador: tomadorToDps(input.tomador),
    servico: {
      local: { cLocPrestacao: location },
      cTribNac: String(first.c_trib_nac),
      ...(first.c_trib_mun ? { cTribMun: first.c_trib_mun } : {}),
      ...(first.nbs ? { cNBS: first.nbs } : {}),
      xDescServ,
    },
    valores: {
      vServ: cents(gross),
      ...(discount > 0 ? { vDescIncond: cents(discount) } : {}),
    },
    tributacao: { issqn, totTrib },
  };
}
