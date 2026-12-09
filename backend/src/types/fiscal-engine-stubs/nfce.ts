/** Stub de tipagem CJS — runtime resolve `@petimi/fiscal-engine/nfce` no pacote ESM. */

export type NfceHomologSimIssueInput = {
  emitCnpj: string;
  emitIe: string;
  cMun: string;
  crt: '1' | '2' | '3' | '4';
  serie: number;
  nNF: number;
  items: Array<{
    cProd: string;
    xProd: string;
    ncm: string;
    cfop: string;
    csosn?: string;
    cest?: string;
    uCom: string;
    qComMilli: number;
    vUnComCents: number;
    vDescCents?: number;
  }>;
  payments: Array<{ tPag: '01' | '03' | '04' | '17' | '18' | '99'; vPagCents: number }>;
  contingencyNNF?: number;
};

export type NfceHomologSimIssueResult = {
  mode: 'sim';
  environment: 'homologation';
  tpAmb: 2;
  persistence: 'ephemeral_no_fiscal_tables';
  model: '65';
  draft: unknown;
  contingencyDraft: unknown | null;
  eventCodes: Record<string, string>;
  governmentLive: false;
  accountingPlaceholders: false;
  poc2LiveStatus: 'blocked';
  gate0Status: 'closed';
  realCertificateUsed: false;
};

export function issueNfceHomologationSim(
  _input: NfceHomologSimIssueInput,
): NfceHomologSimIssueResult {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export function buildNfceHomologationDraft(_input: unknown): unknown {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}
