/**
 * NFS-e Nacional — exports públicos do motor fiscal (Fatia 2).
 * Derivado com segurança da PoC 1 (`experiments/fiscal-poc/src/nfse-20261124/`),
 * preservando a PoC original intacta.
 */

export {
  MODULO_SCHEMA_20261124,
  montarDps20261124,
  assinarDps20261124,
  validarNoSchema20261124,
  type DadosDps20261124,
  type Servico20261124,
  type ValoresDps20261124,
  type Tributacao20261124,
  type IbsCbsDps20261124,
} from './buildDps20261124.js';

export {
  normalizarIdDpsConsulta,
  consultarDpsContratoOficial,
  criarClienteNfseAdaptado,
  type IdDpsNormalizado,
} from './nfseAdapter.js';

export {
  transmitirDpsAssinada,
  recuperarEventoNfse,
  cancelarNfse,
  criarSessaoNfseHomologacao,
  criarSessaoNfseSimHomologacao,
  type SessaoNfseHomologacao,
  type DpsAssinadaComId,
  type DesfechoTransmissao,
  type DesfechoCancelamento,
  type EventoNfse,
} from './transmissao.js';

export {
  issueNfseHomologationSim,
  type NfseHomologSimIssueInput,
  type NfseHomologSimIssueResult,
} from './homologationSimIssue.js';

/** Limitações conhecidas do leitor DANFSe `@sinete/da@0.4.0` no schema 20261124. */
export const DANFSE_KNOWN_LIMITATIONS_20261124 = [
  'MITIGADO (PDF): prepareNfseXmlForDanfseReader injeta finNFSe/indDest em IBSCBS só na geração do PDF — artefato XML persistido permanece intacto.',
  'PARCIAL: cStat 101 — CSTAT_LABEL no motor; leitor pode ainda imprimir "101" literal.',
  'PARCIAL: truncamento Simples Nacional — label ME/EPP encurtado quando detectado; layout Helvetica permanece upstream.',
  'Tipografia Helvetica (não Arial / não PDF/A) — limitação upstream @sinete/da.',
  'QR ≥ 15,2 mm: assert heurístico por tamanho do PDF; conferência visual no manual continua recomendada.',
] as const;

export {
  extractDpsDigestValue,
  assertDpsDigestMatch,
  prepareNfseXmlForDanfseReader,
  assertDanfsePdfCompliance,
  DANFSE_COMPAT_NOTES_20261124,
} from './danfseCompat.js';
