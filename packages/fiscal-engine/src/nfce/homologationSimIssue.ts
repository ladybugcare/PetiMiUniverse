/**
 * NFC-e 65 (SP) — emissão simulada / rascunho homologação (tpAmb=2).
 *
 * Não usa credenciais governamentais (A1/CSC reais).
 * PoC 2 `--live` permanece BLOCKED (Gate 0).
 *
 * Emitente, CRT, numeração e códigos chegam resolvidos pelo backend a partir de
 * cadastros aprovados; nenhum valor é completado aqui.
 */

import {
  buildNfceHomologationDraft,
  normalizeNfceCnpj,
  NFCE_EVENT_CODES,
  type NfceBuildInput,
  type NfceCrt,
  type NfceDocumentDraft,
  type NfceItemInput,
  type NfcePaymentMethodCandidate,
} from './builder.js';

export type NfceHomologSimIssueInput = {
  emitCnpj: string;
  emitIe: string;
  cMun: string;
  crt: NfceCrt;
  serie: number;
  nNF: number;
  items: NfceItemInput[];
  payments: Array<{ tPag: NfcePaymentMethodCandidate; vPagCents: number }>;
  /** Número reservado para o rascunho em contingência (tpEmis=9); sem ele não há contingência. */
  contingencyNNF?: number;
};

export type NfceHomologSimIssueResult = {
  mode: 'sim';
  environment: 'homologation';
  tpAmb: 2;
  persistence: 'ephemeral_no_fiscal_tables';
  model: '65';
  draft: NfceDocumentDraft;
  contingencyDraft: NfceDocumentDraft | null;
  eventCodes: typeof NFCE_EVENT_CODES;
  governmentLive: false;
  accountingPlaceholders: false;
  poc2LiveStatus: 'blocked';
  gate0Status: 'closed';
  realCertificateUsed: false;
};

function digits(value: string): string {
  return value.replace(/\D+/g, '');
}

/**
 * Monta rascunho NFC-e homologação (+ opcional contingência).
 * Transmissão SEFAZ-SP real permanece fora de escopo até PoC 2 `--live`.
 */
export function issueNfceHomologationSim(input: NfceHomologSimIssueInput): NfceHomologSimIssueResult {
  const emitCnpj = normalizeNfceCnpj(input.emitCnpj);
  const emitIe = digits(input.emitIe);
  const cMun = digits(input.cMun);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(emitCnpj)) {
    throw new Error('CNPJ do emitente deve ter 14 posições (12 letras/dígitos + 2 dígitos verificadores).');
  }
  if (!emitIe) throw new Error('IE SP do emitente é obrigatória no rascunho NFC-e.');
  if (cMun.length !== 7) throw new Error('cMun (IBGE) deve ter 7 dígitos.');

  const base: NfceBuildInput = {
    serie: input.serie,
    nNF: input.nNF,
    crt: input.crt,
    emitCnpj,
    emitIe,
    cMun,
    items: input.items,
    payments: input.payments,
  };

  const draft = buildNfceHomologationDraft(base);
  const contingencyDraft =
    input.contingencyNNF !== undefined
      ? buildNfceHomologationDraft({ ...base, contingency: true, nNF: input.contingencyNNF })
      : null;

  if (contingencyDraft && contingencyDraft.tpEmis !== 9) {
    throw new Error('Rascunho de contingência deveria ter tpEmis=9.');
  }

  return {
    mode: 'sim',
    environment: 'homologation',
    tpAmb: 2,
    persistence: 'ephemeral_no_fiscal_tables',
    model: '65',
    draft,
    contingencyDraft,
    eventCodes: NFCE_EVENT_CODES,
    governmentLive: false,
    accountingPlaceholders: false,
    poc2LiveStatus: 'blocked',
    gate0Status: 'closed',
    realCertificateUsed: false,
  };
}
