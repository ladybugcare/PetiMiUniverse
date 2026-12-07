/**
 * Contratos e builder NFC-e 65 (SP) — Fatia 2.
 *
 * Status: homologação técnica via `--sim` comprovada na PoC 2; PoC 2 `--live` ainda BLOCKED (Gate 0).
 * Enquadramentos tributários (NCM/CEST/CFOP/CSOSN/PIS-COFINS/IBS-CBS) permanecem
 * `pending_accountant_approval` — nunca assumidos como regra definitiva.
 */

import { checkNonProductionFiscalTarget } from '@petimi/fiscal-contracts';
import { normalizarDecimalXsd } from '../decimal.js';

export type NfcePaymentMethodCandidate =
  | '01' // dinheiro
  | '03' // crédito
  | '04' // débito
  | '17' // pix
  | '18' // transferência
  | '99'; // outros (pendente mapeamento contábil)

export type NfceTaxPlaceholderStatus = 'pending_accountant_approval' | 'standard_sefaz_placeholder';

export type NfceItemInput = {
  cProd: string;
  xProd: string;
  /** Placeholder técnico — pendente parecer contábil (Portaria SRE 20/2026). */
  ncm: string;
  cfop: string;
  csosn: string;
  uCom: string;
  qCom: string;
  /** Valor unitário em string decimal; normalizado para TSDec2V2. */
  vUnCom: string;
  /** Ausente quando os códigos vêm de perfil tributário aprovado (sem placeholder). */
  taxPlaceholderStatus?: NfceTaxPlaceholderStatus;
};

export type NfceDocumentDraft = {
  modelo: '65';
  serie: number;
  nNF: number;
  tpAmb: 2;
  tpEmis: 1 | 9;
  natOp: string;
  emitCnpj: string;
  emitIe: string;
  emitUf: 'SP';
  cMun: string;
  items: NfceItemInput[];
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

function centsToTsDec2V2(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new Error(`vPagCents inválido: ${cents}`);
  }
  const intPart = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, '0');
  return `${intPart}.${frac}`;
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

  const warnings: string[] = [];
  for (const item of input.items) {
    if (item.taxPlaceholderStatus === 'pending_accountant_approval') {
      warnings.push(
        `Item ${item.cProd}: enquadramento tributário pendente de parecer contábil (NCM/CEST/CFOP/CSOSN).`,
      );
    }
  }

  const payments = input.payments.map((p) => {
    const ruleStatus =
      p.ruleStatus ??
      (p.tPag === '99' ? 'pending_accountant_approval' : 'standard_sefaz');
    if (ruleStatus === 'pending_accountant_approval') {
      warnings.push(`Pagamento tPag=${p.tPag}: mapeamento pendente de parecer contábil (Q-V1-03).`);
    }
    return {
      tPag: p.tPag,
      vPag: centsToTsDec2V2(p.vPagCents),
      ruleStatus,
    };
  });

  return {
    modelo: '65',
    serie: input.serie,
    nNF: input.nNF,
    tpAmb: 2,
    tpEmis: input.contingency ? 9 : 1,
    natOp: 'VENDA DE MERCADORIA',
    emitCnpj: input.emitCnpj.replace(/\D+/g, ''),
    emitIe: input.emitIe.replace(/\D+/g, ''),
    emitUf: 'SP',
    cMun: input.cMun,
    items: input.items.map((it) => ({
      ...it,
      vUnCom: normalizarDecimalXsd(it.vUnCom, 'TSDec2V2'),
    })),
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
