/**
 * NFC-e 65 (SP) — emissão simulada / rascunho homologação (tpAmb=2).
 *
 * Não usa credenciais governamentais (A1/CSC reais).
 * PoC 2 `--live` permanece BLOCKED (Gate 0).
 * Enquadramentos tributários = placeholders pending_accountant_approval.
 */

import {
  buildNfceHomologationDraft,
  NFCE_EVENT_CODES,
  type NfceBuildInput,
  type NfceDocumentDraft,
} from './builder.js';

export type NfceHomologSimIssueInput = {
  emitCnpj: string;
  emitIe: string;
  cMun: string;
  serie?: number;
  nNF?: number;
  /** Centavos do item único de teste. */
  vItemCents?: number;
  xProd?: string;
  tPag?: '01' | '03' | '04' | '17' | '18' | '99';
  /** Inclui segundo rascunho em contingência tpEmis=9. */
  includeContingencyDraft?: boolean;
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
  accountingPlaceholders: true;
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
  const emitCnpj = digits(input.emitCnpj);
  const emitIe = digits(input.emitIe);
  const cMun = digits(input.cMun);
  if (emitCnpj.length !== 14) throw new Error('CNPJ emitente deve ter 14 dígitos.');
  if (!emitIe) throw new Error('IE SP do emitente é obrigatória no rascunho NFC-e.');
  if (cMun.length !== 7) throw new Error('cMun (IBGE) deve ter 7 dígitos.');

  const vItemCents = input.vItemCents ?? 8990;
  if (!Number.isSafeInteger(vItemCents) || vItemCents <= 0) {
    throw new Error('vItemCents inválido.');
  }

  const base: NfceBuildInput = {
    serie: input.serie ?? 1,
    nNF: input.nNF ?? Math.floor(Date.now() / 1000) % 900_000,
    emitCnpj,
    emitIe,
    cMun,
    items: [
      {
        cProd: 'PET-SKU-001',
        xProd: input.xProd ?? 'Produto pet homologacao (placeholder NCM)',
        ncm: '23091000',
        cfop: '5102',
        csosn: '102',
        uCom: 'UN',
        qCom: '1.0000',
        vUnCom: (vItemCents / 100).toFixed(2),
        taxPlaceholderStatus: 'pending_accountant_approval',
      },
    ],
    payments: [
      {
        tPag: input.tPag ?? '17',
        vPagCents: vItemCents,
        ruleStatus: input.tPag === '99' ? 'pending_accountant_approval' : 'standard_sefaz',
      },
    ],
  };

  const draft = buildNfceHomologationDraft(base);
  const contingencyDraft = input.includeContingencyDraft
    ? buildNfceHomologationDraft({ ...base, contingency: true, nNF: base.nNF + 1 })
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
    accountingPlaceholders: true,
    poc2LiveStatus: 'blocked',
    gate0Status: 'closed',
    realCertificateUsed: false,
  };
}
