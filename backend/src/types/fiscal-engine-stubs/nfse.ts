/** Stub de tipagem CJS — runtime resolve `@petimi/fiscal-engine/nfse` no pacote ESM. */

export type NfseHomologSimIssueInput = {
  cnpj: string;
  im?: string;
  xNome: string;
  cMun: string;
  xMun?: string;
  uf?: 'SP';
  cep?: string;
  cTribNac: string;
  xDescServ: string;
  vServ: string;
  serie?: string;
  nDPS?: string;
  tomador: { cpf?: string; cnpj?: string; xNome: string };
  opSimpNac?: '1' | '2' | '3';
  regApTribSN?: '1' | '2' | '3';
  incluirIbsCbs?: boolean;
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
  schemaValidated20261124: true;
  accountingPlaceholders: true;
  gate0Status: 'closed';
};

export async function issueNfseHomologationSim(
  _input: NfseHomologSimIssueInput,
): Promise<NfseHomologSimIssueResult> {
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
