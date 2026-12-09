/**
 * Contratos e builder NFC-e 65 (SP) — Fatia 2.
 *
 * Status: homologação técnica via `--sim` comprovada na PoC 2; PoC 2 `--live` ainda BLOCKED (Gate 0).
 * Enquadramentos tributários (NCM/CEST/CFOP/CSOSN) chegam do perfil aprovado e o regime (CRT)
 * da configuração aprovada do emitente. O builder não completa código ausente.
 */

import { checkNonProductionFiscalTarget } from '@petimi/fiscal-contracts';

export type NfcePaymentMethodCandidate =
  | '01' // dinheiro
  | '03' // crédito
  | '04' // débito
  | '17' // pix
  | '18' // transferência
  | '99'; // outros (pendente mapeamento contábil)

/** CRT: 1 Simples Nacional, 2 Simples com excesso de sublimite, 3 regime normal, 4 MEI. */
export type NfceCrt = '1' | '2' | '3' | '4';

export type NfceItemInput = {
  cProd: string;
  xProd: string;
  ncm: string;
  cfop: string;
  /** Obrigatório para CRT 1/2/4 (Simples/MEI). */
  csosn?: string;
  cest?: string;
  uCom: string;
  /** Quantidade em milésimos (1 unidade = 1000), evita ponto flutuante. */
  qComMilli: number;
  vUnComCents: number;
  /** Desconto do item em centavos (rateio do desconto do cabeçalho incluído). */
  vDescCents?: number;
};

export type NfceDraftItem = {
  nItem: number;
  cProd: string;
  xProd: string;
  ncm: string;
  cfop: string;
  csosn: string | null;
  cest: string | null;
  uCom: string;
  qCom: string;
  vUnCom: string;
  vProd: string;
  vDesc: string | null;
};

export type NfceDocumentDraft = {
  modelo: '65';
  serie: number;
  nNF: number;
  tpAmb: 2;
  tpEmis: 1 | 9;
  natOp: string;
  crt: NfceCrt;
  emitCnpj: string;
  emitIe: string;
  emitUf: 'SP';
  cMun: string;
  items: NfceDraftItem[];
  totals: { vProd: string; vDesc: string; vNF: string };
  payments: Array<{
    tPag: NfcePaymentMethodCandidate;
    vPag: string;
    ruleStatus: 'standard_sefaz' | 'pending_accountant_approval';
  }>;
  warnings: string[];
};

export type NfceBuildInput = {
  serie: number;
  nNF: number;
  crt: NfceCrt;
  emitCnpj: string;
  emitIe: string;
  cMun: string;
  items: NfceItemInput[];
  payments: Array<{
    tPag: NfcePaymentMethodCandidate;
    /** Centavos inteiros. */
    vPagCents: number;
    ruleStatus?: 'standard_sefaz' | 'pending_accountant_approval';
  }>;
  contingency?: boolean;
};

/** CNPJ sem pontuação, preservando letras do CNPJ alfanumérico. */
export function normalizeNfceCnpj(raw: string): string {
  return raw.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

export function centsToTsDec2V2(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new Error(`valor em centavos inválido: ${cents}`);
  }
  const intPart = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, '0');
  return `${intPart}.${frac}`;
}

function milliToQCom(milli: number): string {
  const intPart = Math.floor(milli / 1000);
  return `${intPart}.${String(milli % 1000).padStart(3, '0')}0`;
}

/** vProd do item = arredondamento de quantidade × unitário (centavos). */
export function nfceItemGrossCents(item: Pick<NfceItemInput, 'qComMilli' | 'vUnComCents'>): number {
  return Math.round((item.qComMilli * item.vUnComCents) / 1000);
}

/**
 * Monta rascunho canônico de NFC-e 65 somente em homologação (tpAmb=2).
 * Não transmite; não assina; não persiste.
 */
export function buildNfceHomologationDraft(input: NfceBuildInput): NfceDocumentDraft {
  const target = checkNonProductionFiscalTarget({
    tpAmb: 2,
    environment: 'homologation',
    model: 'nfce',
    endpointHost: 'homologacao.nfce.fazenda.sp.gov.br',
  });
  if (!target.allowed) {
    throw new Error(target.message);
  }
  if (!Number.isSafeInteger(input.nNF) || input.nNF <= 0) {
    throw new Error('nNF deve vir da numeração durável do emitente.');
  }
  if (!['1', '2', '3', '4'].includes(input.crt)) {
    throw new Error('CRT do emitente ausente: aprove a configuração tributária do emitente.');
  }
  if (input.items.length === 0) throw new Error('NFC-e sem itens.');

  const problems: string[] = [];
  const warnings: string[] = [];
  let totalGross = 0;
  let totalDesc = 0;
  const items: NfceDraftItem[] = input.items.map((it, idx) => {
    const n = idx + 1;
    const ncm = it.ncm.replace(/\D+/g, '');
    const cfop = it.cfop.replace(/\D+/g, '');
    const csosn = (it.csosn ?? '').replace(/\D+/g, '');
    const cest = (it.cest ?? '').replace(/\D+/g, '');
    if (!it.xProd.trim()) problems.push(`item ${n}: descrição ausente`);
    if (!/^\d{8}$/.test(ncm)) problems.push(`item ${n}: NCM deve ter 8 dígitos`);
    if (!/^[5-7]\d{3}$/.test(cfop)) problems.push(`item ${n}: CFOP de saída inválido`);
    if (cest && !/^\d{7}$/.test(cest)) problems.push(`item ${n}: CEST deve ter 7 dígitos`);
    if (input.crt === '3') {
      problems.push(
        `item ${n}: regime normal (CRT 3) exige CST de ICMS, ainda não suportado no perfil; emissão bloqueada`,
      );
    } else if (!/^\d{3}$/.test(csosn)) {
      problems.push(`item ${n}: CSOSN obrigatório para Simples/MEI (3 dígitos)`);
    }
    if (!Number.isSafeInteger(it.qComMilli) || it.qComMilli <= 0) {
      problems.push(`item ${n}: quantidade inválida`);
    }
    if (!Number.isSafeInteger(it.vUnComCents) || it.vUnComCents <= 0) {
      problems.push(`item ${n}: valor unitário inválido`);
    }
    const gross = nfceItemGrossCents(it);
    const desc = it.vDescCents ?? 0;
    if (!Number.isSafeInteger(desc) || desc < 0 || desc >= gross) {
      problems.push(`item ${n}: desconto deve ser menor que o valor do item`);
    }
    totalGross += gross;
    totalDesc += Math.max(0, desc);
    return {
      nItem: n,
      cProd: it.cProd.trim(),
      xProd: it.xProd.trim(),
      ncm,
      cfop,
      csosn: csosn || null,
      cest: cest || null,
      uCom: it.uCom,
      qCom: milliToQCom(Math.max(0, it.qComMilli)),
      vUnCom: centsToTsDec2V2(Math.max(0, it.vUnComCents)),
      vProd: centsToTsDec2V2(Math.max(0, gross)),
      vDesc: desc > 0 ? centsToTsDec2V2(desc) : null,
    };
  });
  if (problems.length > 0) {
    throw new Error(`NFC-e bloqueada: ${problems.join('; ')}.`);
  }

  const vNF = totalGross - totalDesc;
  const payments = input.payments.map((p) => {
    const ruleStatus =
      p.ruleStatus ??
      (p.tPag === '99' ? 'pending_accountant_approval' : 'standard_sefaz');
    if (ruleStatus === 'pending_accountant_approval') {
      warnings.push(`Pagamento tPag=${p.tPag}: mapeamento pendente de parecer contábil (Q-V1-03).`);
    }
    return { tPag: p.tPag, vPag: centsToTsDec2V2(p.vPagCents), ruleStatus };
  });
  const paid = input.payments.reduce((acc, p) => acc + p.vPagCents, 0);
  if (paid !== vNF) {
    throw new Error(
      `NFC-e bloqueada: pagamentos (${centsToTsDec2V2(paid)}) diferem do total da nota (${centsToTsDec2V2(vNF)}).`,
    );
  }

  return {
    modelo: '65',
    serie: input.serie,
    nNF: input.nNF,
    tpAmb: 2,
    tpEmis: input.contingency ? 9 : 1,
    natOp: 'VENDA DE MERCADORIA',
    crt: input.crt,
    emitCnpj: normalizeNfceCnpj(input.emitCnpj),
    emitIe: input.emitIe.replace(/\D+/g, ''),
    emitUf: 'SP',
    cMun: input.cMun,
    items,
    totals: {
      vProd: centsToTsDec2V2(totalGross),
      vDesc: centsToTsDec2V2(totalDesc),
      vNF: centsToTsDec2V2(vNF),
    },
    payments,
    warnings,
  };
}

/** Eventos NFC-e suportados no motor (contratos; transmissão Gate 0 / Fatia 5). */
export const NFCE_EVENT_CODES = {
  cancelamento: '110111',
  substituicao: '110112',
  inutilizacao: 'inutilizacao',
} as const;

export type NfceEventCode = (typeof NFCE_EVENT_CODES)[keyof typeof NFCE_EVENT_CODES];
