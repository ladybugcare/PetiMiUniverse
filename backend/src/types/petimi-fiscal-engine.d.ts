/**
 * Declarações mínimas para o motor fiscal ESM (DEV-FISCAL-001).
 * A implementação vive em `packages/fiscal-engine` (import dinâmico em runtime).
 */

declare module '@petimi/fiscal-engine' {
  export function assertHomologationOnlyTransport(
    url: string,
    body: string | undefined,
    mode: string,
  ): void;
}

declare module '@petimi/fiscal-engine/outbox' {
  export class InMemoryDurableOutboxStore {
    constructor(snapshot?: { jobs: unknown[] });
    reserveIdentityAndEnqueue(input: Record<string, unknown>): {
      identityReservedBeforeHttp: true;
      outboxJob: { jobId: string; documentId: string | null };
      documentIdentityKey: string;
    };
    enqueue(input: {
      clinicId: string;
      fiscalEmitterId: string;
      documentId: string | null;
      kind: string;
      operationFingerprint: string;
      payloadHash: string;
      nowIso?: string;
    }): { jobId: string; documentId: string | null };
    leaseNext(opts: {
      workerId: string;
      leaseMs: number;
      nowIso?: string;
    }):
      | { leased: true; job: { jobId: string }; fencingToken: number }
      | { leased: false; reason: string };
    complete(opts: {
      jobId: string;
      fencingToken: number;
      status: string;
      nowIso?: string;
    }): { ok: boolean; reason?: string };
    simulateProcessRestart(): InMemoryDurableOutboxStore;
  }
}

declare module '@petimi/fiscal-engine/nfse' {
  export type NfseHomologSimIssueInput = {
    /** DPS resolvida pelo backend (fiscalNfseTaxResolution). */
    dps: Record<string, unknown>;
    prestadorNome: string;
    municipioNome: string;
    endereco: { xLgr: string; nro: string; xBairro: string; UF: string; CEP: string };
    clockIso?: string;
  };

  export type NfseHomologSimIssueResult = {
    mode: 'sim';
    environment: 'homologation';
    tpAmb: 2;
    persistence: 'ephemeral_no_fiscal_tables';
    idDps45: string;
    idConsulta42: string;
    accessKey: string;
    nNfse: string | null;
    dpsXmlByteLength: number;
    nfseXmlByteLength: number;
    nfseXml: string;
    dpsXml20261124: string;
    schemaValidated20261124: true;
    accountingPlaceholders: false;
    gate0Status: 'closed';
  };

  export function issueNfseHomologationSim(
    input: NfseHomologSimIssueInput,
  ): Promise<NfseHomologSimIssueResult>;

  export function extractDpsDigestValue(xml: string): string | undefined;
  export function assertDpsDigestMatch(opts: {
    signedDpsXml: string;
    authorizedNfseXml: string;
  }): { ok: true; digest: string };
  export function prepareNfseXmlForDanfseReader(authorizedNfseXml: string): {
    xmlForPdf: string;
    finNFSe: string | null;
    indDest: string | null;
    cStat: string | null;
    finLabel: string | null;
    cStatLabel: string | null;
    mutations: string[];
  };
  export function assertDanfsePdfCompliance(opts: {
    pdfBytes: Buffer;
    accessKey?: string | null;
    expectCancelledWatermark?: boolean;
    expectSubstitutionRef?: boolean;
    minQrHintBytes?: number;
  }): {
    ok: true;
    hasPdfMagic: true;
    hasDanfseHint: boolean;
    hasAccessKey: boolean;
    hasCancelHint: boolean;
    hasSubstHint: boolean;
  };
  export const DANFSE_COMPAT_NOTES_20261124: readonly string[];
}

declare module '@petimi/fiscal-engine/nfce' {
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
    input: NfceHomologSimIssueInput,
  ): NfceHomologSimIssueResult;

  export function buildNfceHomologationDraft(input: unknown): unknown;
}
