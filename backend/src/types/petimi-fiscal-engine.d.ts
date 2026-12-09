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

  export type DpsAssinadaComId = { idDps45: string; idConsulta42: string; xml: string };
  export type SessaoNfseHomologacao = {
    cliente: unknown;
    relogio: { agora: () => Date };
    leiaute: '20261124' | 'sim-20260727';
    titularCnpj: string;
    montarEAssinar(dados: Record<string, unknown>): Promise<DpsAssinadaComId>;
  };
  export type DesfechoTransmissao =
    | {
        tipo: 'autorizado';
        chaveAcesso: string;
        nNFSe: string | null;
        xml: string;
        cStat: string | null;
        xMotivo: string | null;
        recuperado: boolean;
      }
    | { tipo: 'recusado'; cStat: string; xMotivo: string }
    | { tipo: 'desconhecido'; motivo: string }
    | { tipo: 'divergente'; chaveAcesso: string; motivo: string };
  export type EventoNfse = { tpEvento: string; nSeqEvento: number; xml: string; id: string; dhProc: string | null };
  export type DesfechoCancelamento =
    | { tipo: 'registrado'; evento: EventoNfse; cStat: string | null; xMotivo: string | null; recuperado: boolean }
    | { tipo: 'recusado'; cStat: string; xMotivo: string }
    | { tipo: 'desconhecido'; motivo: string };
  export function transmitirDpsAssinada(
    cliente: unknown,
    xml: string,
    opcoes: { tentativaAnteriorPodeTerChegado: boolean },
  ): Promise<DesfechoTransmissao>;
  export function recuperarEventoNfse(
    cliente: unknown,
    chave: string,
    tpEvento: '101101' | '105102',
    nSeqEvento?: number,
  ): Promise<EventoNfse | null>;
  export function cancelarNfse(
    cliente: unknown,
    pedido: { chave: string; cMotivo: '1' | '2' | '9'; xMotivo: string; autorCnpj: string },
  ): Promise<DesfechoCancelamento>;
  export function criarSessaoNfseHomologacao(opcoes: {
    cliente: unknown;
    relogio: { agora: () => Date };
    assinador: unknown;
    titularCnpj: string;
  }): SessaoNfseHomologacao;
  export function criarSessaoNfseSimHomologacao(opcoes: {
    cnpj: string;
    prestadorNome: string;
    municipio: { cMun: string; nome: string };
    endereco: { xLgr: string; nro: string; xBairro: string; UF: string; CEP: string };
    servicos: Array<{ codigo: string; descricao: string; aliquota: string }>;
    clockIso?: string;
    interceptor?: unknown;
  }): Promise<SessaoNfseHomologacao>;
  export function montarDps20261124(
    dados: Record<string, unknown>,
    opcoes: { ambiente: 'homologacao'; tempo: unknown; verAplic?: string },
  ): Promise<{ ok: true; valor: { id: string; xml: string } } | { ok: false; ocorrencias: unknown[] }>;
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
