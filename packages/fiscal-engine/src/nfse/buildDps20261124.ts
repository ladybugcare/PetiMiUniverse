/**
 * Builder de DPS para o pacote oficial de Produção Restrita de 24/11/2026
 * (`esquemas-xsd-producao-restrita-20261124.zip` — Release 2 da NT SE/CGNFS-e nº 009 v1.01).
 *
 * RASTREABILIDADE E LICENÇA (Apache-2.0):
 * Derivado de `@sinete/nfse/src/build.ts` (sinete@0.8.0, licença Apache-2.0 — ver
 * `LICENSE.sinete-apache-2.0` e `NOTICE.sinete` neste diretório).
 *
 * Modificações estritamente necessárias para o schema `nfse/1.01-20261124`:
 * 1. Usa `DPSElement` e tipos gerados do XSD oficial de 24/11/2026 (`./schema-1.01-20261124.js`).
 * 2. Emite `finNFSe` (obrigatório, padrão `'0'`), `indDest` (obrigatório, padrão `'0'`) e
 *    `dest` (opcional) diretamente em `<infDPS>`, conforme mudança estrutural do Release 2 da NT 009.
 * 3. Emite `<IBSCBS>` conforme `TCRTCInfoIBSCBS` de 24/11/2026 (sem `finNFSe`, `indDest` e `dest`
 *    duplicados dentro de `<IBSCBS>`, e com suporte a `cIndOp` opcional, `bensMoveis` e `condominios`).
 * 4. Mantém validação estrita contra o XSD (`validarRaiz(DPSElement, xml)`), nunca desabilitada.
 *
 * Isolado exclusivamente no laboratório fiscal (`experiments/fiscal-poc/`).
 */

import type { Ambiente, Assinador, ContextoDeTempo, Ocorrencia } from 'sinete/core';
import { ErroDeConfiguracao, formatarDataHoraComFuso, tpAmbDoAmbiente } from 'sinete/core';
import { assinarXml, ErroXml } from 'sinete/core/xml';
import {
  cTribNacDps,
  DECLARACAO_XML,
  formatarValor,
  idDps,
  VERSAO_LEIAUTE,
  type ClassificacaoIbsCbs,
  type DpsMontada,
  type InscricaoFederal,
  type Issqn,
  type LocalPrestacao,
  type MontarDpsOpcoes,
  type ResultadoMontagemDps,
  type Substituicao,
  type Valor,
} from 'sinete/nfse';
import type { ElementoRaiz } from 'sinete/schemas';
import { ErroSerializacao, serializarRaiz, validarRaiz } from 'sinete/schemas';
import { cnpjValido, cpfValido } from 'sinete/validators';
import {
  DPSElement,
  type TCAtvEvento,
  type TCComExterior,
  type TCInfDPS,
  type TCInfoAjusteBC,
  type TCInfoCompl,
  type TCInfoObra,
  type TCInfoPessoa,
  type TCInfoPrestador,
  type TCInfoValores,
  type TCRTCInfoBensMoveis,
  type TCRTCInfoCondominios,
  type TCRTCInfoDest,
  type TCRTCInfoIBSCBS,
  type TCRTCInfoImovel,
  type TCServ,
  type TCTribFederal,
  type TCTribMunicipal,
  type TCTribTotal,
  type TSEmitenteDPS,
  type TSMotivoEmisTI,
  type TSRTCFinNFSe,
  type TSRTCIndDest,
  type TSRTCIndFinal,
  type TSRTCTpEnteGov,
  type TSRTCTpOper,
} from './schema-1.01-20261124.js';

export const MODULO_SCHEMA_20261124 = 'nfse/1.01-20261124';

const BRASILIA = -180;

export interface Servico20261124 {
  readonly local: LocalPrestacao;
  readonly cTribNac: string;
  readonly cTribMun?: string;
  readonly xDescServ: string;
  readonly cNBS?: string;
  readonly cIntContrib?: string;
  readonly comExt?: TCComExterior;
  readonly obra?: TCInfoObra;
  readonly atvEvento?: TCAtvEvento;
  readonly infoCompl?: TCInfoCompl;
}

export interface ValoresDps20261124 {
  readonly vServ: Valor;
  readonly vReceb?: Valor;
  readonly vDescIncond?: Valor;
  readonly vDescCond?: Valor;
  /** Ajuste de base de cálculo (`vAjusteBC`, substitui `vDedRed` no pacote 20261124). */
  readonly ajusteBC?: TCInfoAjusteBC;
}

export interface Tributacao20261124 {
  readonly issqn: Issqn;
  readonly federal?: TCTribFederal;
  readonly totTrib?: TCTribTotal;
}

/**
 * Grupo `<IBSCBS>` no schema de 24/11/2026: `finNFSe`, `indDest` e `dest`
 * migraram para a raiz de `<infDPS>`; `CST` e `cClassTrib` subiram para `<valores><trib>`.
 */
export interface IbsCbsDps20261124 {
  readonly indFinal?: TSRTCIndFinal;
  readonly cIndOp?: string;
  readonly tpOper?: TSRTCTpOper;
  readonly refNFSe?: readonly string[];
  readonly tpEnteGov?: TSRTCTpEnteGov;
  readonly imovel?: TCRTCInfoImovel;
  readonly bensMoveis?: readonly TCRTCInfoBensMoveis[];
  readonly condominios?: TCRTCInfoCondominios;
  readonly classificacao: ClassificacaoIbsCbs;
}

export interface DadosDps20261124 {
  readonly serie: string | number;
  readonly nDPS: string | number | bigint;
  readonly dCompet?: string;
  readonly tpEmit?: TSEmitenteDPS;
  readonly cMotivoEmisTI?: TSMotivoEmisTI;
  /** Finalidade da emissão em `<infDPS>` (obrigatório no XSD 20261124; padrão `'0'` = regular). */
  readonly finNFSe?: TSRTCFinNFSe;
  readonly chNFSeRej?: string;
  readonly cLocEmi: string;
  readonly substituicao?: Substituicao;
  readonly prestador: TCInfoPrestador;
  readonly tomador?: TCInfoPessoa;
  /** Indicador de destinatário em `<infDPS>` (obrigatório no XSD 20261124; padrão `'0'` = próprio tomador). */
  readonly indDest?: TSRTCIndDest;
  /** Destinatário em `<infDPS>` (opcional; usado quando `indDest === '1'`). */
  readonly destinatario?: TCRTCInfoDest;
  readonly intermediario?: TCInfoPessoa;
  readonly servico: Servico20261124;
  readonly valores: ValoresDps20261124;
  readonly tributacao: Tributacao20261124;
  readonly ibsCbs?: IbsCbsDps20261124;
}

type Doc = { CNPJ?: string; CPF?: string; NIF?: string; cNaoNIF?: string };

function conferirDocumento(doc: Doc | undefined, path: string, issues: Ocorrencia[]): void {
  if (doc === undefined) return;
  if (doc.CNPJ !== undefined && !cnpjValido(doc.CNPJ)) {
    issues.push({ caminho: `${path}.CNPJ`, code: 'documento_invalido', mensagem: 'CNPJ inválido (DV)' });
  }
  if (doc.CPF !== undefined && !cpfValido(doc.CPF)) {
    issues.push({ caminho: `${path}.CPF`, code: 'documento_invalido', mensagem: 'CPF inválido (DV)' });
  }
}

function inscricaoDoEmitente(input: DadosDps20261124, issues: Ocorrencia[]): InscricaoFederal | undefined {
  const tp = input.tpEmit ?? '1';
  const [quem, path]: [Doc | undefined, string] =
    tp === '1'
      ? [input.prestador as Doc, 'prestador']
      : tp === '2'
        ? [input.tomador as Doc | undefined, 'tomador']
        : [input.intermediario as Doc | undefined, 'intermediario'];
  if (quem?.CNPJ !== undefined) return { CNPJ: quem.CNPJ };
  if (quem?.CPF !== undefined) return { CPF: quem.CPF };
  issues.push({
    caminho: path,
    code: 'emitente_sem_inscricao',
    mensagem: `o emitente da DPS (tpEmit ${tp}) precisa de CNPJ ou CPF: é a inscrição que forma o Id`,
  });
  return undefined;
}

function texto(v: string | number | bigint, pattern: RegExp, path: string, issues: Ocorrencia[]): string {
  const s = String(v).trim();
  if (!pattern.test(s)) {
    issues.push({ caminho: path, code: 'campo_invalido', mensagem: `valor fora do formato: ${s}` });
  }
  return s;
}

function formatarCampoValor(
  v: Valor | undefined,
  caminho: string,
  issues: Ocorrencia[],
): string | undefined {
  if (v === undefined) return undefined;
  return formatarValor(v, caminho, issues);
}

function ibsCbsDps20261124(g: IbsCbsDps20261124, issues: Ocorrencia[]): TCRTCInfoIBSCBS {
  const c = g.classificacao;
  const dif = c.diferimento;
  const pct = (v: Valor, campo: string): string =>
    formatarValor(v, `ibsCbs.classificacao.diferimento.${campo}`, issues) ?? '0';
  const temDetalhes =
    c.cCredPres !== undefined || c.tributacaoRegular !== undefined || dif !== undefined;
  return {
    ...(g.indFinal === undefined ? {} : { indFinal: g.indFinal }),
    ...(g.cIndOp === undefined ? {} : { cIndOp: g.cIndOp }),
    ...(g.tpOper === undefined ? {} : { tpOper: g.tpOper }),
    ...(g.refNFSe === undefined ? {} : { gRefNFSe: { refNFSe: [...g.refNFSe] } }),
    ...(g.tpEnteGov === undefined ? {} : { tpEnteGov: g.tpEnteGov }),
    ...(g.imovel === undefined ? {} : { imovel: g.imovel }),
    ...(g.bensMoveis === undefined ? {} : { bensMoveis: [...g.bensMoveis] }),
    ...(g.condominios === undefined ? {} : { condominios: g.condominios }),
    valores: {
      trib: {
        CST: c.CST,
        cClassTrib: c.cClassTrib,
        ...(temDetalhes
          ? {
              gIBSCBS: {
                ...(c.cCredPres === undefined ? {} : { cCredPres: c.cCredPres }),
                ...(c.tributacaoRegular === undefined
                  ? {}
                  : { gTribRegular: c.tributacaoRegular }),
                ...(dif === undefined
                  ? {}
                  : {
                      gDif: {
                        pDifUF: pct(dif.pDifUF, 'pDifUF'),
                        pDifMun: pct(dif.pDifMun, 'pDifMun'),
                        pDifCBS: pct(dif.pDifCBS, 'pDifCBS'),
                      },
                    }),
              },
            }
          : {}),
      },
    },
  };
}

function servico20261124(input: DadosDps20261124, issues: Ocorrencia[]): TCServ {
  const s = input.servico;
  let cTribNac = s.cTribNac;
  try {
    cTribNac = cTribNacDps(s.cTribNac);
  } catch (e) {
    issues.push({ caminho: 'servico.cTribNac', code: 'campo_invalido', mensagem: (e as Error).message });
  }
  return {
    locPrest: s.local,
    cServ: {
      cTribNac,
      ...(s.cTribMun === undefined ? {} : { cTribMun: s.cTribMun }),
      xDescServ: s.xDescServ,
      ...(s.cNBS === undefined ? {} : { cNBS: s.cNBS }),
      ...(s.cIntContrib === undefined ? {} : { cIntContrib: s.cIntContrib }),
    },
    ...(s.comExt === undefined ? {} : { comExt: s.comExt }),
    ...(s.obra === undefined ? {} : { obra: s.obra }),
    ...(s.atvEvento === undefined ? {} : { atvEvento: s.atvEvento }),
    ...(s.infoCompl === undefined ? {} : { infoCompl: s.infoCompl }),
  };
}

function totalTributos(input: DadosDps20261124, issues: Ocorrencia[]): TCTribTotal {
  const regime = (input.tpEmit ?? '1') === '1' ? input.prestador.regTrib.opSimpNac : undefined;
  const t = input.tributacao.totTrib;
  const path = 'tributacao.totTrib';
  if (t === undefined) {
    if (regime === '2') return { indTotTrib: '0' };
    issues.push({
      caminho: path,
      code: 'campo_obrigatorio',
      mensagem:
        regime === undefined
          ? 'informe o total de tributos do emitente (tomador ou intermediário): o regime dele não vem na DPS'
          : 'informe vTotTrib ou pTotTrib (e pTotTribSN no ME/EPP): indTotTrib só vale para o MEI (E0712, E0713)',
    });
    return { indTotTrib: '0' };
  }
  const recusa = (codigo: string, campo: string): void => {
    issues.push({
      caminho: `${path}.${campo}`,
      code: 'campo_proibido',
      mensagem: `${campo} não é permitido para este regime do Simples Nacional (${codigo})`,
    });
  };
  if (t.indTotTrib !== undefined && regime === '3') recusa('E0712', 'indTotTrib');
  if (t.indTotTrib !== undefined && regime === '1') recusa('E0713', 'indTotTrib');
  if (t.pTotTribSN !== undefined && regime === '2') recusa('E0710', 'pTotTribSN');
  if (t.pTotTribSN !== undefined && regime === '1') recusa('E0713', 'pTotTribSN');
  if (t.pTotTribSN === undefined) return t;
  // TSDec2V2 exige 0.00–99.99. "6.0" e "6" viram "6.00"; o validador XSD recusava o texto cru.
  const pTotTribSN = formatarValor(t.pTotTribSN, `${path}.pTotTribSN`, issues);
  if (pTotTribSN !== undefined && !/^(?:0\.\d{2}|[1-9]\d?\.\d{2})$/.test(pTotTribSN)) {
    issues.push({
      caminho: `${path}.pTotTribSN`,
      code: 'campo_invalido',
      mensagem: `pTotTribSN precisa ficar entre 0.00 e 99.99 (TSDec2V2); recebido: ${t.pTotTribSN}`,
    });
  }
  return { pTotTribSN: pTotTribSN ?? t.pTotTribSN };
}

function valores20261124(input: DadosDps20261124, issues: Ocorrencia[]): TCInfoValores {
  const v = input.valores;
  const vServ = formatarCampoValor(v.vServ, 'valores.vServ', issues) ?? '0.00';
  const vReceb = formatarCampoValor(v.vReceb, 'valores.vReceb', issues);
  const vDescIncond = formatarCampoValor(v.vDescIncond, 'valores.vDescIncond', issues);
  const vDescCond = formatarCampoValor(v.vDescCond, 'valores.vDescCond', issues);
  const iss = input.tributacao.issqn;
  const pAliq = formatarCampoValor(iss.pAliq, 'tributacao.issqn.pAliq', issues);
  const tribMun: TCTribMunicipal = {
    tribISSQN: iss.tribISSQN,
    ...(iss.cPaisResult === undefined ? {} : { cPaisResult: iss.cPaisResult }),
    ...(iss.tpImunidade === undefined ? {} : { tpImunidade: iss.tpImunidade }),
    ...(iss.exigSusp === undefined ? {} : { exigSusp: iss.exigSusp }),
    ...(iss.BM === undefined ? {} : { BM: iss.BM }),
    tpRetISSQN: iss.tpRetISSQN,
    ...(pAliq === undefined ? {} : { pAliq }),
  };
  return {
    vServPrest: { ...(vReceb === undefined ? {} : { vReceb }), vServ },
    ...(vDescIncond === undefined && vDescCond === undefined
      ? {}
      : {
          vDescCondIncond: {
            ...(vDescIncond === undefined ? {} : { vDescIncond }),
            ...(vDescCond === undefined ? {} : { vDescCond }),
          },
        }),
    ...(v.ajusteBC === undefined ? {} : { vAjusteBC: v.ajusteBC }),
    trib: {
      tribMun,
      ...(input.tributacao.federal === undefined ? {} : { tribFed: input.tributacao.federal }),
      totTrib: totalTributos(input, issues),
    },
  };
}

export function validarNoSchema20261124(raiz: ElementoRaiz<unknown>, xml: string): Ocorrencia[] {
  try {
    return validarRaiz(raiz, xml).map((i) => ({
      caminho: i.caminho,
      code: 'schema',
      mensagem: `${i.code}: ${i.mensagem}`,
      origem: 'montagem',
    }));
  } catch (e) {
    if (!(e instanceof ErroXml)) throw e;
    return [{ caminho: '/', code: 'caractere_invalido', mensagem: `XML inválido: ${e.message}`, origem: 'montagem' }];
  }
}

/**
 * Monta e valida estritamente a DPS no schema oficial de Produção Restrita de 24/11/2026 (`nfse/1.01-20261124`).
 * A validação contra o XSD (`validarRaiz(DPSElement, xml)`) é obrigatória e nunca desabilitada.
 */
export async function montarDps20261124(
  entrada: DadosDps20261124,
  opcoes: MontarDpsOpcoes,
): Promise<ResultadoMontagemDps> {
  if (opcoes.ambiente !== 'homologacao') {
    throw new ErroDeConfiguracao(
      'montarDps20261124 é exclusivo para ambiente de homologacao (Produção Restrita). tpAmb=1 bloqueado (DEV-FISCAL-001).',
    );
  }
  const issues: Ocorrencia[] = [];
  const offset = opcoes.deslocamentoMin ?? BRASILIA;
  const verAplic = opcoes.verAplic ?? 'PetMiFiscalEng 0.1';
  if (verAplic.length === 0 || verAplic.length > 20) {
    throw new ErroDeConfiguracao('verAplic precisa ter de 1 a 20 caracteres');
  }

  const dhEmi = formatarDataHoraComFuso(opcoes.tempo.emissao.agora(), offset);
  const dCompet =
    entrada.dCompet ?? formatarDataHoraComFuso(opcoes.tempo.fatoGerador.agora(), offset).slice(0, 10);
  if (dCompet > dhEmi.slice(0, 10)) {
    issues.push({
      caminho: 'dCompet',
      code: 'competencia_posterior_emissao',
      mensagem: 'a data de competência não pode ser posterior à data de emissão (E0015)',
    });
  }

  const serie = texto(entrada.serie, /^(?:\d{1,4}|[0-8]\d{4})$/, 'serie', issues);
  const nDPS = texto(entrada.nDPS, /^[1-9]\d{0,14}$/, 'nDPS', issues);
  conferirDocumento(entrada.prestador as Doc, 'prestador', issues);
  conferirDocumento(entrada.tomador as Doc | undefined, 'tomador', issues);
  conferirDocumento(entrada.intermediario as Doc | undefined, 'intermediario', issues);
  conferirDocumento(entrada.destinatario as Doc | undefined, 'destinatario', issues);

  const emitente = inscricaoDoEmitente(entrada, issues);
  let id = '';
  if (emitente !== undefined) {
    try {
      id = idDps({ cLocEmi: entrada.cLocEmi, emitente, serie, nDPS });
    } catch (e) {
      issues.push({ caminho: 'cLocEmi', code: 'campo_invalido', mensagem: (e as Error).message });
    }
  }

  const inf: TCInfDPS = {
    Id: id,
    tpAmb: tpAmbDoAmbiente(opcoes.ambiente),
    dhEmi,
    verAplic,
    serie,
    nDPS,
    dCompet,
    tpEmit: entrada.tpEmit ?? '1',
    ...(entrada.cMotivoEmisTI === undefined ? {} : { cMotivoEmisTI: entrada.cMotivoEmisTI }),
    finNFSe: entrada.finNFSe ?? '0',
    ...(entrada.chNFSeRej === undefined ? {} : { chNFSeRej: entrada.chNFSeRej }),
    cLocEmi: entrada.cLocEmi,
    ...(entrada.substituicao === undefined ? {} : { subst: entrada.substituicao }),
    prest: entrada.prestador,
    ...(entrada.tomador === undefined ? {} : { toma: entrada.tomador }),
    indDest: entrada.indDest ?? '0',
    ...(entrada.destinatario === undefined ? {} : { dest: entrada.destinatario }),
    ...(entrada.intermediario === undefined ? {} : { interm: entrada.intermediario }),
    serv: servico20261124(entrada, issues),
    valores: valores20261124(entrada, issues),
    ...(entrada.ibsCbs === undefined ? {} : { IBSCBS: ibsCbsDps20261124(entrada.ibsCbs, issues) }),
  };

  if (issues.length > 0) {
    return { ok: false, ocorrencias: issues.map((i) => ({ ...i, origem: i.origem ?? 'entrada' })) };
  }

  let corpo: string;
  try {
    corpo = serializarRaiz(DPSElement, { versao: VERSAO_LEIAUTE, infDPS: inf });
  } catch (e) {
    if (!(e instanceof ErroSerializacao)) throw e;
    return {
      ok: false,
      ocorrencias: [{ caminho: e.caminho, code: 'schema', mensagem: e.message, origem: 'montagem' }],
    };
  }

  const xml = DECLARACAO_XML + corpo;
  const schema = validarNoSchema20261124(DPSElement, xml);
  if (schema.length > 0) return { ok: false, ocorrencias: schema };

  return {
    ok: true,
    valor: {
      xml,
      id,
      ambiente: opcoes.ambiente,
      modulo: MODULO_SCHEMA_20261124,
      dhEmi,
      dCompet,
    },
  };
}

/** Assina a DPS montada no schema `20261124` (XMLDSig enveloped sobre `infDPS`). */
export async function assinarDps20261124(dps: DpsMontada, assinador: Assinador): Promise<string> {
  return assinarXml(dps.xml, { id: dps.id }, assinador);
}
