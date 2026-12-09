/** Stub de tipagem CJS — runtime resolve `@petimi/fiscal-engine/nfse` no pacote ESM. */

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

export async function issueNfseHomologationSim(
  _input: NfseHomologSimIssueInput,
): Promise<NfseHomologSimIssueResult> {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export type ResultadoMontagemDps20261124 =
  | { ok: true; valor: { id: string; xml: string } }
  | { ok: false; ocorrencias: Array<{ caminho: string; code: string; mensagem: string }> };

export async function montarDps20261124(
  _dados: Record<string, unknown>,
  _opcoes: { ambiente: 'homologacao'; tempo: unknown; verAplic?: string },
): Promise<ResultadoMontagemDps20261124> {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export async function assinarDps20261124(_dps: { id: string; xml: string }, _assinador: unknown): Promise<string> {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export function extractDpsDigestValue(_xml: string): string | undefined {
  return undefined;
}

export function assertDpsDigestMatch(_opts: {
  signedDpsXml: string;
  authorizedNfseXml: string;
}): { ok: true; digest: string } {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export function prepareNfseXmlForDanfseReader(_authorizedNfseXml: string): {
  xmlForPdf: string;
  finNFSe: string | null;
  indDest: string | null;
  cStat: string | null;
  finLabel: string | null;
  cStatLabel: string | null;
  mutations: string[];
} {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export function assertDanfsePdfCompliance(_opts: {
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
} {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export const DANFSE_COMPAT_NOTES_20261124: readonly string[] = [];

export type DpsAssinadaComId = { idDps45: string; idConsulta42: string; xml: string };

/** `cliente` é o ClienteNfse do sinete (opaco para o CJS). */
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

export type EventoNfse = {
  tpEvento: string;
  nSeqEvento: number;
  xml: string;
  id: string;
  dhProc: string | null;
};

export type DesfechoCancelamento =
  | { tipo: 'registrado'; evento: EventoNfse; cStat: string | null; xMotivo: string | null; recuperado: boolean }
  | { tipo: 'recusado'; cStat: string; xMotivo: string }
  | { tipo: 'desconhecido'; motivo: string };

export async function transmitirDpsAssinada(
  _cliente: unknown,
  _xml: string,
  _opcoes: { tentativaAnteriorPodeTerChegado: boolean },
): Promise<DesfechoTransmissao> {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export async function recuperarEventoNfse(
  _cliente: unknown,
  _chave: string,
  _tpEvento: '101101' | '105102',
  _nSeqEvento?: number,
): Promise<EventoNfse | null> {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export async function cancelarNfse(
  _cliente: unknown,
  _pedido: { chave: string; cMotivo: '1' | '2' | '9'; xMotivo: string; autorCnpj: string },
): Promise<DesfechoCancelamento> {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export function criarSessaoNfseHomologacao(_opcoes: {
  cliente: unknown;
  relogio: { agora: () => Date };
  assinador: unknown;
  titularCnpj: string;
}): SessaoNfseHomologacao {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export async function criarSessaoNfseSimHomologacao(_opcoes: {
  cnpj: string;
  prestadorNome: string;
  municipio: { cMun: string; nome: string };
  endereco: { xLgr: string; nro: string; xBairro: string; UF: string; CEP: string };
  servicos: Array<{ codigo: string; descricao: string; aliquota: string }>;
  clockIso?: string;
  interceptor?: unknown;
}): Promise<SessaoNfseHomologacao> {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export function normalizarIdDpsConsulta(_id: string): { idDps45: string; idConsulta42: string } {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}

export function criarClienteNfseAdaptado(_opcoes: Record<string, unknown>): unknown {
  throw new Error('fiscal-engine stub: somente tipagem do build CJS');
}
