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
  issueNfseHomologationSim,
  type NfseHomologSimIssueInput,
  type NfseHomologSimIssueResult,
} from './homologationSimIssue.js';

/** Limitações conhecidas do leitor DANFSe `@sinete/da@0.4.0` no schema 20261124 (não bloqueiam emissão). */
export const DANFSE_KNOWN_LIMITATIONS_20261124 = [
  'Leitor não mapeia finNFSe/indDest em <infDPS> (exibe FINALIDADE: -).',
  'cStat 101 sem descrição textual na substituta.',
  'Possível truncamento de texto de regime (cortados >= 1).',
  'Tipografia Helvetica (não Arial / não PDF/A).',
] as const;
