/**
 * Adapter isolado de NFS-e Nacional para a Etapa 0 (Produção Restrita `nfse/1.01-20261124` + contrato `GET /dps/{id}`).
 *
 * Isolado exclusivamente em `experiments/fiscal-poc/` (sem tocar em produção nem em `node_modules`).
 *
 * Causa raiz corrigida neste adapter:
 * - No XML da DPS, `<infDPS Id="DPS...">` possui 45 posições (`"DPS"` + 42 posições).
 * - Na API REST da SEFIN Nacional (`GET /dps/{id}` e `HEAD /dps/{id}`), o Manual do Contribuinte/Municípios v1.2
 *   define o identificador pelos 42 dígitos sem o prefixo `"DPS"`:
 *   `cLocEmi(7) + tpInsc(1) + inscricao(14, CPF com 000 à esquerda) + serie(5) + nDPS(15)`.
 * - `@sinete/nfse@0.4.1` (`consultarDps` e `resolverEnvioSemResposta`) envia o Id de 45 posições com `"DPS"`, o que
 *   resultou em HTTP 400 na Produção Restrita em 03/12/2026 (`SefinNacional_1.6.0`), enquanto `@sinete/sefaz-sim@0.4.1`
 *   mascarava a incompatibilidade por indexar e aceitar 45 posições.
 */

import type { Ambiente, Assinador, Autorizado, Logger, Relogio } from 'sinete/core';
import {
  contextoDeTempo,
  criarAutorizado,
  ErroDeConfiguracao,
  ErroDeValidacao,
  ErroRespostaInvalida,
  tpAmbDoAmbiente,
} from 'sinete/core';
import type { ElementoXml } from 'sinete/core/xml';
import {
  atributoDe,
  descendentes,
  lerXml,
  primeiroFilho,
  textoDe,
  XMLDSIG_NS,
} from 'sinete/core/xml';
import {
  assinarDps,
  criarClienteNfse,
  lerChaveNfse,
  montarDps,
  NFSE_NS,
  recuperarEventoRegistrado,
  type CancelamentoPedido,
  type ClienteNfse,
  type ClienteNfseOpcoes,
  type DadosDps,
  type EnvioOpcoes,
  type EventoRegistrado,
  type InscricaoFederal,
  type MontarDpsOpcoes,
  type NfseConsultada,
  type NfseGerada,
  type ResolucaoEnvio,
  type ResultadoNfse,
} from 'sinete/nfse';
import {
  type AoDecidir,
  type Desfecho,
  type DesfechoEvento,
  type Emissor,
  type EmissorOpcoes,
  type EmitirOpcoes,
} from 'sinete/emissor';
import {
  criarEmissor,
  type ContextoEmissor,
  type ModoEnvio,
  type PerfilDocumento,
} from 'sinete/emissor/perfil';
import { danfse, gerarPdf } from 'sinete/da/nfse';
import { prepareNfseXmlForDanfseReader } from './danfseCompat.js';
import {
  nfseEndpoint,
  type EndpointResolvido,
  type PedidoTransporte,
  type RespostaTransporte,
  type Transporte,
} from 'sinete/transport';
import {
  redirecionarNfseParaSim,
  transporteSim,
  URL_BASE_SIM,
  type NfseSim,
  type TransporteSimOpcoes,
} from '@sinete/sefaz-sim';
import { wrapWithProductionGuard } from '../security/transportGuards.js';
import {
  assinarDps20261124,
  montarDps20261124,
  type DadosDps20261124,
} from './buildDps20261124.js';

const ID_DPS_42_RE = /^(\d{7})([12])([0-9A-Z]{14})(\d{5})(\d{15})$/;
const ID_DPS_45_RE = /^DPS(\d{7}[12][0-9A-Z]{14}\d{20})$/;

export interface IdDpsNormalizado {
  /** Identificador de 45 posições usado em `<infDPS Id="DPS...">` no XML. */
  readonly idDps45: string;
  /** Identificador de 42 posições usado no path `GET /dps/{id}` e `HEAD /dps/{id}` da SEFIN Nacional. */
  readonly idConsulta42: string;
  readonly cLocEmi: string;
  readonly tpInsc: '1' | '2';
  readonly inscricao14: string;
  readonly serie5: string;
  readonly nDps15: string;
}

/**
 * Normaliza e valida um identificador de DPS (aceita 45 posições com prefixo `DPS` ou 42 posições sem prefixo)
 * e retorna ambos os formatos canônicos (`idDps45` para XML e `idConsulta42` para `GET /dps/{id}`).
 */
export function normalizarIdDpsConsulta(idOu42: string): IdDpsNormalizado {
  const bruto = idOu42.trim();
  let id42: string;
  if (bruto.startsWith('DPS')) {
    const m45 = ID_DPS_45_RE.exec(bruto);
    if (m45 === null) {
      throw new ErroDeConfiguracao(`Id de DPS (45 posições) inválido: ${idOu42}`);
    }
    id42 = m45[1]!;
  } else {
    if (!ID_DPS_42_RE.test(bruto)) {
      throw new ErroDeConfiguracao(
        `Identificador de DPS inválido (esperado 42 posições sem prefixo ou DPS + 42 posições): ${idOu42}`,
      );
    }
    id42 = bruto;
  }

  const m = ID_DPS_42_RE.exec(id42);
  if (m === null) {
    throw new ErroDeConfiguracao(`Identificador de DPS inválido: ${idOu42}`);
  }
  const [, cLocEmi, tpInsc, inscricao14, serie5, nDps15] = m as unknown as [
    string,
    string,
    '1' | '2',
    string,
    string,
    string,
  ];

  if (tpInsc === '1' && !/^000\d{11}$/.test(inscricao14)) {
    throw new ErroDeConfiguracao(
      `Identificador de DPS com CPF (tpInsc=1) deve preencher 000 à esquerda (14 posições): ${idOu42}`,
    );
  }
  if (tpInsc === '2' && !/^[0-9A-Z]{12}\d{2}$/.test(inscricao14)) {
    throw new ErroDeConfiguracao(
      `Identificador de DPS com CNPJ (tpInsc=2) em formato inválido: ${idOu42}`,
    );
  }
  if (/^0{15}$/.test(nDps15)) {
    throw new ErroDeConfiguracao(`Identificador de DPS não pode ter nDPS zerado: ${idOu42}`);
  }

  return {
    idDps45: `DPS${id42}`,
    idConsulta42: id42,
    cLocEmi,
    tpInsc,
    inscricao14,
    serie5,
    nDps15,
  };
}

function lerJsonSeguro(texto: string): Record<string, unknown> | undefined {
  if (!texto.trim()) return undefined;
  try {
    const v = JSON.parse(texto) as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function codigosErroJson(json: Record<string, unknown> | undefined): string[] {
  const arr = json?.erros ?? json?.Erros;
  if (!Array.isArray(arr)) return [];
  return arr
    .map((e) => {
      if (typeof e !== 'object' || e === null) return '';
      const r = e as Record<string, unknown>;
      return String(r.codigo ?? r.Codigo ?? '');
    })
    .filter(Boolean);
}

/**
 * Consulta `GET /dps/{id}` utilizando estritamente o identificador de **42 posições** (sem o prefixo `DPS`),
 * conforme o Manual da API do Sistema Nacional NFS-e e o comportamento da SEFIN Produção Restrita.
 */
export async function consultarDpsContratoOficial(
  cliente: ClienteNfse,
  idOu42: string,
  opcoes?: EnvioOpcoes,
): Promise<{ readonly idDps: string; readonly idConsulta: string; readonly chaveAcesso: string } | undefined> {
  const norm = normalizarIdDpsConsulta(idOu42);
  const endpoint: EndpointResolvido =
    cliente.opcoes.endpoint?.('sefin', cliente.ambiente) ??
    nfseEndpoint({ ambiente: cliente.ambiente, api: 'sefin' });
  const baseUrl = endpoint.url.replace(/\/+$/, '');
  const url = `${baseUrl}/dps/${norm.idConsulta42}`;

  const res = await cliente.opcoes.transporte.enviar({
    url,
    metodo: 'GET',
    cabecalhos: { accept: 'application/json' },
    endpoint,
    ...(opcoes?.signal === undefined ? {} : { signal: opcoes.signal }),
    ...(cliente.opcoes.timeoutMs === undefined ? {} : { timeoutMs: cliente.opcoes.timeoutMs }),
  });

  if (res.status === 404) return undefined;
  const json = lerJsonSeguro(res.texto());
  if (res.status !== 200 || json === undefined) {
    throw new ErroRespostaInvalida(`consultarDps: HTTP ${res.status} inesperado`, {
      detalhes: {
        operacao: 'consultarDps',
        status: res.status,
        idConsulta42: norm.idConsulta42,
        codigos: codigosErroJson(json),
      },
    });
  }
  const chaveAcesso = json.chaveAcesso ?? json.ChaveAcesso;
  if (typeof chaveAcesso !== 'string' || !chaveAcesso.trim()) {
    throw new ErroRespostaInvalida('consultarDps: campo chaveAcesso ausente na resposta 200');
  }
  lerChaveNfse(chaveAcesso);
  return {
    idDps: norm.idDps45,
    idConsulta: norm.idConsulta42,
    chaveAcesso,
  };
}

/**
 * Cria um `ClienteNfse` isolado que corrige `consultarDps` para enviar o identificador de 42 posições
 * (sem prefixo `DPS`) no endpoint `GET /dps/{id}`.
 */
export function criarClienteNfseAdaptado(opcoes: ClienteNfseOpcoes): ClienteNfse {
  const base = criarClienteNfse(opcoes);
  return {
    ...base,
    async consultarDps(idDps, envOpcoes) {
      const achado = await consultarDpsContratoOficial(base, idDps, envOpcoes);
      return achado === undefined ? undefined : { idDps: achado.idDps, chaveAcesso: achado.chaveAcesso };
    },
  };
}

function lerDpsMinimo(xml: string): { readonly id: string; readonly tpAmb: string } {
  if (!xml.startsWith('<?xml')) {
    throw new ErroDeConfiguracao('DPS sem a declaração XML UTF-8');
  }
  let root: ElementoXml;
  try {
    root = lerXml(xml).raiz;
  } catch (cause) {
    throw new ErroDeConfiguracao('DPS não é XML bem formado', { cause });
  }
  const inf = primeiroFilho(root, 'infDPS', NFSE_NS);
  if (root.local !== 'DPS' || root.ns !== NFSE_NS || inf === undefined) {
    throw new ErroDeConfiguracao('o documento não é uma DPS');
  }
  const id = atributoDe(inf, 'Id') ?? '';
  const tpAmbEl = primeiroFilho(inf, 'tpAmb', NFSE_NS);
  return {
    id,
    tpAmb: tpAmbEl === undefined ? '' : textoDe(tpAmbEl).trim(),
  };
}

function digestDaDps(xml: string): string | undefined {
  let root: ElementoXml;
  try {
    root = lerXml(xml.replace(/^<\?xml[^?]*\?>/, '')).raiz;
  } catch {
    return undefined;
  }
  let dps: ElementoXml | undefined;
  for (const d of descendentes(root)) {
    if (d.local === 'DPS' && d.ns === NFSE_NS) {
      dps = d;
      break;
    }
  }
  const sig = dps && primeiroFilho(dps, 'Signature', XMLDSIG_NS);
  if (sig === undefined) return undefined;
  for (const d of descendentes(sig)) {
    if (d.local === 'DigestValue' && d.ns === XMLDSIG_NS) return textoDe(d).trim();
  }
  return undefined;
}

const CSTAT_NFSE_DESCRICOES: Readonly<Record<string, string>> = {
  '100': 'NFS-e Gerada',
  '101': 'NFS-e de Substituição',
  '102': 'NFS-e de Decisão Judicial',
  '103': 'NFS-e Avulsa',
  '107': 'NFS-e MEI',
};

function resultadoGerada(
  nfse: NfseConsultada,
  idDps: string,
): Autorizado<NfseGerada> {
  const inf = nfse.nfse.infNFSe;
  const cStat = inf.cStat;
  const xMotivo = CSTAT_NFSE_DESCRICOES[cStat] ?? 'NFS-e gerada';
  return criarAutorizado(
    { cStat, xMotivo },
    {
      chaveAcesso: nfse.chaveAcesso,
      idDps,
      xml: nfse.xml,
      nfse: nfse.nfse,
      nNFSe: inf.nNFSe,
      dhProc: inf.dhProc,
      alertas: [],
      dataHoraProcessamento: undefined,
      versaoAplicativo: undefined,
    },
  );
}

/**
 * Versão corrigida de `resolverEnvioSemResposta` que consulta `GET /dps/{id42}` sem o prefixo `DPS`.
 * Nunca cria uma nova identidade fiscal (`nDPS`) quando o estado anterior é desconhecido.
 */
export async function resolverEnvioSemRespostaAdaptado(
  cliente: ClienteNfse,
  dpsAssinada: string,
  anterior?: ResultadoNfse<NfseGerada>,
  opcoes?: EnvioOpcoes,
): Promise<ResolucaoEnvio> {
  const { id, tpAmb } = lerDpsMinimo(dpsAssinada);
  const norm = normalizarIdDpsConsulta(id);
  if (tpAmb !== tpAmbDoAmbiente(cliente.ambiente)) {
    throw new ErroDeConfiguracao(
      `DPS com tpAmb ${tpAmb} num cliente de ${cliente.ambiente}: consulte no ambiente da DPS`,
    );
  }
  const dps = await consultarDpsContratoOficial(cliente, norm.idConsulta42, opcoes);
  if (dps === undefined) {
    if (anterior?.tipo === 'recusado' && anterior.cStat === 'E0014') {
      return {
        acao: 'indefinida',
        motivo: 'o envio voltou E0014, mas a consulta da DPS (42 posições) não localizou a NFS-e gerada',
      };
    }
    return { acao: 'reenviar', dpsAssinada };
  }

  const nfse = await cliente.consultar(dps.chaveAcesso, opcoes);
  if (nfse === undefined) {
    return {
      acao: 'indefinida',
      motivo: 'a DPS consta como processada, mas a NFS-e da chave devolvida não foi encontrada',
      chaveAcesso: dps.chaveAcesso,
    };
  }
  if (nfse.nfse.infNFSe?.DPS?.infDPS?.Id !== norm.idDps45) {
    return {
      acao: 'indefinida',
      motivo: 'a NFS-e da consulta não corresponde ao Id da DPS',
      chaveAcesso: dps.chaveAcesso,
    };
  }
  const nosso = digestDaDps(dpsAssinada);
  const registrado = digestDaDps(nfse.xml);
  if (nosso !== undefined && registrado !== undefined && nosso !== registrado) {
    return { acao: 'divergente', chaveAcesso: dps.chaveAcesso, nfse };
  }

  return {
    acao: 'concluida',
    chaveAcesso: dps.chaveAcesso,
    nfse,
    resultado: resultadoGerada(nfse, norm.idDps45),
  };
}

export interface ContratoSimInterceptorContext {
  readonly request: PedidoTransporte;
  readonly tentativa: number;
  readonly metodo: string;
  readonly path: string;
}

export type ContratoSimInterceptor = (
  ctx: ContratoSimInterceptorContext,
  next: (req: PedidoTransporte) => Promise<RespostaTransporte>,
) => Promise<RespostaTransporte>;

/**
 * Cria um `Transporte` para o `@sinete/sefaz-sim` com **fidelidade ao contrato real da SEFIN Produção Restrita**:
 * - `GET /dps/DPS...` (45 posições com prefixo `DPS`) devolve **HTTP 400**, reproduzindo o comportamento real da SEFIN
 *   em 03/12/2026 (`Identificador de DPS inválido`).
 * - `GET /dps/<42-posições>` (sem prefixo `DPS`) é traduzido na fronteira do simulador para a chave interna do
 *   `@sinete/sefaz-sim@0.4.1`, permitindo testar o adapter oficial de 42 posições ponta a ponta.
 * - Envolve automaticamente `wrapWithProductionGuard(..., 'sim')`.
 */
export function criarSimTransporteContratoReal(
  sim: NfseSim,
  opcoes: TransporteSimOpcoes & { readonly interceptor?: ContratoSimInterceptor } = {},
): Transporte {
  const { interceptor, ...simOpts } = opcoes;
  const baseSim = transporteSim(sim, simOpts);
  let tentativa = 0;

  const simuladorComContrato42: Transporte = {
    capacidades: baseSim.capacidades,
    async enviar(request: PedidoTransporte): Promise<RespostaTransporte> {
      tentativa += 1;
      const u = new URL(request.url);
      const metodo = (request.metodo ?? (request.corpo === undefined ? 'GET' : 'POST')).toUpperCase();

      const executar = async (req: PedidoTransporte): Promise<RespostaTransporte> => {
        const reqUrl = new URL(req.url);
        const dpsMatch = /^\/sefin\/dps\/([^/]+)$/.exec(reqUrl.pathname);
        if (dpsMatch !== null && (metodo === 'GET' || metodo === 'HEAD')) {
          const idParam = dpsMatch[1]!;
          if (idParam.startsWith('DPS')) {
            const body = JSON.stringify({
              tipoAmbiente: 2,
              versaoAplicativo: 'SefinNacional_1.6.0-sim',
              dataHoraProcessamento: new Date().toISOString(),
              erros: [
                {
                  codigo: 'E9999',
                  descricao:
                    'Identificador de DPS inválido na URL: utilize as 42 posições sem o prefixo DPS.',
                },
              ],
            });
            return {
              status: 400,
              cabecalhos: { 'content-type': 'application/json; charset=utf-8' },
              corpo: new TextEncoder().encode(body),
              texto: () => body,
              tls: {
                protocolo: undefined,
                cifra: undefined,
                retomada: undefined,
                certificadoLocalCarregado: undefined,
              },
            };
          }
          if (!ID_DPS_42_RE.test(idParam)) {
            const body = JSON.stringify({
              tipoAmbiente: 2,
              versaoAplicativo: 'SefinNacional_1.6.0-sim',
              dataHoraProcessamento: new Date().toISOString(),
              erros: [{ codigo: 'E9999', descricao: 'Identificador de DPS fora do padrão de 42 posições.' }],
            });
            return {
              status: 400,
              cabecalhos: { 'content-type': 'application/json; charset=utf-8' },
              corpo: new TextEncoder().encode(body),
              texto: () => body,
              tls: {
                protocolo: undefined,
                cifra: undefined,
                retomada: undefined,
                certificadoLocalCarregado: undefined,
              },
            };
          }
          const traduzida = `${reqUrl.origin}/sefin/dps/DPS${idParam}${reqUrl.search}`;
          return baseSim.enviar({ ...req, url: traduzida });
        }
        return baseSim.enviar(req);
      };

      if (interceptor !== undefined) {
        return interceptor(
          { request, tentativa, metodo, path: `${u.pathname}${u.search}` },
          executar,
        );
      }
      return executar(request);
    },
    fechar: () => baseSim.fechar(),
  };

  return redirecionarNfseParaSim(wrapWithProductionGuard(simuladorComContrato42, 'sim'), URL_BASE_SIM);
}

/**
 * Converte entrada `DadosDps20261124` para `DadosDps` (`20260727`) apenas para o simulador local `@sinete/sefaz-sim@0.4.1`,
 * que ainda decodifica DPS no leiaute `1.01-20260727`. No modo `--live`, nunca converte: usa sempre `20261124`.
 */
function converterParaSim20260727(d: DadosDps20261124): DadosDps {
  return {
    serie: d.serie,
    nDPS: d.nDPS,
    ...(d.dCompet === undefined ? {} : { dCompet: d.dCompet }),
    ...(d.tpEmit === undefined ? {} : { tpEmit: d.tpEmit }),
    ...(d.cMotivoEmisTI === undefined ? {} : { cMotivoEmisTI: d.cMotivoEmisTI }),
    cLocEmi: d.cLocEmi,
    ...(d.substituicao === undefined ? {} : { substituicao: d.substituicao }),
    prestador: d.prestador as DadosDps['prestador'],
    ...(d.tomador === undefined
      ? {}
      : {
          tomador: {
            ...d.tomador,
            xNome: d.tomador.xNome ?? 'TOMADOR NAO INFORMADO',
          } as NonNullable<DadosDps['tomador']>,
        }),
    ...(d.intermediario === undefined
      ? {}
      : {
          intermediario: {
            ...d.intermediario,
            xNome: d.intermediario.xNome ?? 'INTERMEDIARIO NAO INFORMADO',
          } as NonNullable<DadosDps['intermediario']>,
        }),
    servico: {
      local: d.servico.local,
      cTribNac: d.servico.cTribNac,
      ...(d.servico.cTribMun === undefined ? {} : { cTribMun: d.servico.cTribMun }),
      xDescServ: d.servico.xDescServ,
      ...(d.servico.cNBS === undefined ? {} : { cNBS: d.servico.cNBS }),
      ...(d.servico.cIntContrib === undefined ? {} : { cIntContrib: d.servico.cIntContrib }),
      ...(d.servico.infoCompl === undefined ? {} : { infoCompl: d.servico.infoCompl }),
    },
    valores: {
      vServ: d.valores.vServ,
      ...(d.valores.vReceb === undefined ? {} : { vReceb: d.valores.vReceb }),
      ...(d.valores.vDescIncond === undefined ? {} : { vDescIncond: d.valores.vDescIncond }),
      ...(d.valores.vDescCond === undefined ? {} : { vDescCond: d.valores.vDescCond }),
    },
    tributacao: {
      issqn: d.tributacao.issqn,
      ...(d.tributacao.federal === undefined ? {} : { federal: d.tributacao.federal }),
      ...(d.tributacao.totTrib === undefined ? {} : { totTrib: d.tributacao.totTrib }),
    },
    ...(d.ibsCbs === undefined
      ? {}
      : {
          ibsCbs: {
            finNFSe: d.finNFSe ?? '0',
            indDest: d.indDest ?? '0',
            ...(d.ibsCbs.indFinal === undefined ? {} : { indFinal: d.ibsCbs.indFinal }),
            cIndOp: d.ibsCbs.cIndOp ?? '100101',
            ...(d.ibsCbs.tpOper === undefined ? {} : { tpOper: d.ibsCbs.tpOper }),
            ...(d.ibsCbs.refNFSe === undefined ? {} : { refNFSe: d.ibsCbs.refNFSe }),
            ...(d.ibsCbs.tpEnteGov === undefined ? {} : { tpEnteGov: d.ibsCbs.tpEnteGov }),
            ...(d.ibsCbs.imovel === undefined ? {} : { imovel: d.ibsCbs.imovel }),
            classificacao: d.ibsCbs.classificacao,
          } as NonNullable<DadosDps['ibsCbs']>,
        }),
  };
}

export type BrutoNfseAdaptado = ResultadoNfse<NfseGerada> | NfseConsultada;
export type DesfechoNfseAdaptado = Desfecho<NfseGerada, BrutoNfseAdaptado>;
export type DesfechoCancelamentoAdaptado = DesfechoEvento<
  EventoRegistrado,
  ResultadoNfse<EventoRegistrado> | undefined
>;

export interface PerfilNfseAdaptadoOpcoes {
  /**
   * `'20261124'` (padrão para Produção Restrita real) ou `'sim-20260727'` (valida a entrada primeiro no schema estrito
   * `20261124` e serializa no leiaute `20260727` aceito pelo `@sinete/sefaz-sim@0.4.1`).
   */
  readonly leiauteEnvio?: '20261124' | 'sim-20260727';
  readonly montagem?: Omit<Partial<MontarDpsOpcoes>, 'ambiente'>;
  readonly cliente?: Omit<Partial<ClienteNfseOpcoes>, 'transporte' | 'assinador' | 'ambiente' | 'relogio'>;
}

const EVENTOS_JA_REGISTRADOS = new Set(['E0840']);
const INDEFINIDOS_NFSE = new Set(['E0014']);
const TRANSITORIOS_NFSE = new Set(['E9999']);

function idDpsDeXml(xml: string): string {
  const id = /<infDPS\b[^>]*\bId="(DPS[0-9A-Z]{42})"/.exec(xml)?.[1];
  if (id === undefined) {
    throw new ErroDeConfiguracao('DPS assinada sem atributo Id válido (DPS + 42 posições) em <infDPS>');
  }
  return id;
}

function semRespostaAdaptado(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const code = (e as { code?: unknown }).code;
  return (
    code === 'tempo_esgotado' ||
    code === 'resposta_invalida' ||
    code === 'conexao_recusada' ||
    code === 'falha_rede' ||
    code === 'cancelado'
  );
}

function erroCancelado(signal: AbortSignal, onde: string): Error {
  const err = new Error(`${onde}: cancelado pelo chamador`, { cause: signal.reason });
  Object.assign(err, { code: 'cancelado' });
  return err;
}

function falhaSemRespostaAdaptado(e: unknown, signal: AbortSignal | undefined): unknown {
  if (signal?.aborted === true && e === signal.reason) {
    return erroCancelado(signal, 'espera');
  }
  return semRespostaAdaptado(e) ? e : undefined;
}

function causaPendencia(signal: AbortSignal | undefined, ...candidatas: unknown[]): unknown {
  if (signal?.aborted === true) {
    return (
      candidatas.find((c) => (c as { code?: unknown } | undefined)?.code === 'cancelado') ??
      erroCancelado(signal, 'consulta')
    );
  }
  return candidatas.find((c) => c !== undefined);
}

/**
 * Perfil idempotente para `criarEmissor` (`sinete/emissor/perfil`), corrigindo os 2 gaps de `@sinete/emissor/nfse`:
 * 1. Usa `montarDps20261124` + XSD estrito `1.01-20261124` (obrigatório na Produção Restrita atual).
 * 2. Usa `criarClienteNfseAdaptado` e `resolverEnvioSemRespostaAdaptado` (`GET /dps/{id42}` sem prefixo `DPS`).
 */
export function perfilNfseAdaptado(
  opcoes: PerfilNfseAdaptadoOpcoes = {},
): PerfilDocumento<DadosDps20261124, ClienteNfse, NfseGerada, BrutoNfseAdaptado> {
  const leiauteEnvio = opcoes.leiauteEnvio ?? '20261124';

  const recusado = (
    id: string,
    r: { cStat: string; xMotivo: string },
  ): DesfechoNfseAdaptado => ({
    documento: 'nfse',
    tipo: 'recusado',
    id,
    cStat: r.cStat,
    xMotivo: r.xMotivo,
    bruto: r as unknown as BrutoNfseAdaptado,
  });

  const gerada = (id: string, r: Autorizado<NfseGerada>): DesfechoNfseAdaptado => ({
    documento: 'nfse',
    tipo: 'autorizado',
    id,
    cStat: r.cStat,
    xMotivo: r.xMotivo,
    proc: r.valor.xml,
    protocolo: r.valor,
    bruto: r,
  });

  async function autorizar(
    cli: ClienteNfse,
    xml: string,
    reenvia: boolean,
    env?: EnvioOpcoes,
  ): Promise<DesfechoNfseAdaptado> {
    let r: ResultadoNfse<NfseGerada>;
    try {
      r = await cli.autorizar(xml, env);
    } catch (e) {
      const falha = falhaSemRespostaAdaptado(e, env?.signal);
      if (falha === undefined) throw e;
      return resolver(cli, xml, undefined, falha, reenvia, env);
    }
    if (r.tipo === 'autorizado') return gerada(idDpsDeXml(xml), r);
    return INDEFINIDOS_NFSE.has(r.cStat)
      ? resolver(cli, xml, r, undefined, reenvia, env)
      : recusado(idDpsDeXml(xml), r as never);
  }

  async function resolver(
    cli: ClienteNfse,
    xml: string,
    anterior: ResultadoNfse<NfseGerada> | undefined,
    erroEnvio: unknown,
    reenvia: boolean,
    env?: EnvioOpcoes,
  ): Promise<DesfechoNfseAdaptado> {
    const id = idDpsDeXml(xml);
    const ant =
      anterior !== undefined && anterior.tipo === 'recusado'
        ? { anterior: { cStat: anterior.cStat, xMotivo: anterior.xMotivo } }
        : {};
    if (env?.signal?.aborted === true) {
      return {
        documento: 'nfse',
        tipo: 'pendente',
        id,
        motivo: 'sem-resposta',
        causa: causaPendencia(env.signal, erroEnvio),
        ...ant,
      };
    }

    let res: ResolucaoEnvio;
    try {
      res = await resolverEnvioSemRespostaAdaptado(cli, xml, anterior, env);
    } catch (e) {
      const falha = falhaSemRespostaAdaptado(e, env?.signal);
      if (falha === undefined) throw e;
      return {
        documento: 'nfse',
        tipo: 'pendente',
        id,
        motivo: 'sem-resposta',
        causa: causaPendencia(env?.signal, erroEnvio, falha),
        ...ant,
      };
    }

    switch (res.acao) {
      case 'concluida':
        return gerada(id, res.resultado);
      case 'indefinida':
        return {
          documento: 'nfse',
          tipo: 'pendente',
          id,
          motivo: 'consulta-indefinida',
          xMotivo: res.motivo,
          ...ant,
        };
      case 'divergente':
        return {
          documento: 'nfse',
          tipo: 'divergente',
          id,
          chaveRegistrada: res.chaveAcesso,
          ...(anterior !== undefined && anterior.tipo === 'recusado'
            ? { cStat: anterior.cStat, xMotivo: anterior.xMotivo }
            : { xMotivo: 'a DPS gerou uma NFS-e com outro DigestValue' }),
          bruto: res.nfse,
        };
      case 'reenviar':
        // Reavalia pós-await porque o signal pode ter sido abortado durante a consulta:
        if ((env?.signal as AbortSignal | undefined)?.aborted === true) {
          return {
            documento: 'nfse',
            tipo: 'pendente',
            id,
            motivo: 'sem-resposta',
            causa: causaPendencia(env?.signal),
          };
        }
        if (reenvia) return autorizar(cli, res.dpsAssinada, false, env);
        if (anterior !== undefined && anterior.tipo === 'recusado') {
          return recusado(id, anterior);
        }
        if (erroEnvio !== undefined) {
          return { documento: 'nfse', tipo: 'pendente', id, motivo: 'sem-resposta', causa: erroEnvio };
        }
        return {
          documento: 'nfse',
          tipo: 'pendente',
          id,
          motivo: 'consulta-indefinida',
          xMotivo: 'a DPS não gerou NFS-e após o reenvio dos mesmos bytes',
        };
    }
  }

  return {
    tipo: 'nfse',
    indefinido: (cStat) => INDEFINIDOS_NFSE.has(cStat),
    transitorio: (cStat) => TRANSITORIOS_NFSE.has(cStat),
    criarCliente(ctx: ContextoEmissor): ClienteNfse {
      return criarClienteNfseAdaptado({
        transporte: ctx.transporte(),
        assinador: ctx.assinador,
        ambiente: ctx.ambiente,
        relogio: ctx.relogio,
        ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
        ...(ctx.timeoutMs === undefined ? {} : { timeoutMs: ctx.timeoutMs }),
        ...opcoes.cliente,
      });
    },
    async assinar(entrada: DadosDps20261124, ctx: ContextoEmissor) {
      if (ctx.ambiente !== 'homologacao') {
        throw new ErroDeConfiguracao('Este adapter da Etapa 0 opera exclusivamente em homologacao (Produção Restrita).');
      }
      const tempo = contextoDeTempo({ emissao: ctx.relogio });
      const opts = {
        ...opcoes.montagem,
        tempo,
        ambiente: ctx.ambiente,
      };
      // Validação estrita no schema oficial 20261124 ocorre sempre (mesmo no modo sim-20260727).
      const valid20261124 = await montarDps20261124(entrada, opts);
      if (!valid20261124.ok) {
        throw new ErroDeValidacao('a DPS não passou na validação XSD 20261124', valid20261124.ocorrencias);
      }
      if (leiauteEnvio === '20261124') {
        return {
          id: valid20261124.valor.id,
          xml: await assinarDps20261124(valid20261124.valor, ctx.assinador),
        };
      }
      const simRes = await montarDps(converterParaSim20260727(entrada), opts);
      if (!simRes.ok) {
        throw new ErroDeValidacao('a DPS (sim-20260727) não passou na validação', simRes.ocorrencias);
      }
      return {
        id: simRes.valor.id,
        xml: await assinarDps(simRes.valor, ctx.assinador),
      };
    },
    enviar: (cli, xml, modo: ModoEnvio, env?: EnvioOpcoes) =>
      modo === 'primeiro' ? autorizar(cli, xml, true, env) : resolver(cli, xml, undefined, undefined, true, env),
  };
}

export interface EmissorNfseAdaptadoOpcoes
  extends Omit<EmissorOpcoes<NfseGerada, BrutoNfseAdaptado>, 'ambiente'>,
    PerfilNfseAdaptadoOpcoes {
  readonly ambiente?: 'homologacao';
}

export interface EmissorNfseAdaptado
  extends Emissor<DadosDps20261124, ClienteNfse, NfseGerada, BrutoNfseAdaptado> {
  substituir(
    ref: string,
    dps: DadosDps20261124,
    opcoes?: EmitirOpcoes<NfseGerada, BrutoNfseAdaptado>,
  ): Promise<DesfechoNfseAdaptado>;
  consultar(chave: string, opcoes?: EnvioOpcoes): Promise<NfseConsultada | undefined>;
  cancelar(
    pedido: Omit<CancelamentoPedido, 'autor'> & { readonly autor?: InscricaoFederal },
    opcoes?: EnvioOpcoes,
  ): Promise<DesfechoCancelamentoAdaptado>;
  pdf(nfseXml: string): Uint8Array;
  pdfCancelado(nfseXml: string, eventoXml: string): Uint8Array;
}

/**
 * Cria o emissor completo da NFS-e isolado na Etapa 0 com:
 * - Trava + gravação de bytes assinados antes do envio (`TransmissaoStore`)
 * - Correção oficial `GET /dps/{id42}`
 * - Recuperação de cancelamento `e101101` pós-queda/E0840 distinguindo `105102` (substituição) de `101101`
 */
export async function criarEmissorNfseAdaptado(
  opcoes: EmissorNfseAdaptadoOpcoes,
): Promise<EmissorNfseAdaptado> {
  if (opcoes.ambiente !== undefined && opcoes.ambiente !== 'homologacao') {
    throw new ErroDeConfiguracao('Este adapter da Etapa 0 aceita exclusivamente ambiente=homologacao.');
  }
  const base = await criarEmissor(perfilNfseAdaptado(opcoes), {
    ...(opcoes as EmissorOpcoes<NfseGerada, BrutoNfseAdaptado>),
    ambiente: 'homologacao',
  });
  const t = base.titular;
  const titular: InscricaoFederal | undefined =
    t.cnpj !== undefined ? { CNPJ: t.cnpj } : t.cpf !== undefined ? { CPF: t.cpf } : undefined;

  async function recuperarCancelamento(
    chave: string,
    falha: { readonly erro: unknown } | Extract<ResultadoNfse<EventoRegistrado>, { tipo: 'recusado' }>,
    env: EnvioOpcoes | undefined,
  ): Promise<DesfechoCancelamentoAdaptado> {
    const bruto = 'erro' in falha ? undefined : falha;
    if (env?.signal?.aborted === true) {
      return {
        tipo: 'pendente',
        motivo: 'sem-resposta',
        causa: causaPendencia(env.signal),
        bruto,
      };
    }
    try {
      const rec = await recuperarEventoRegistrado(base.cliente, chave, '101101', 1, env);
      if (rec.registrado) {
        return {
          tipo: 'registrado',
          cStat: '135',
          xMotivo: 'Evento registrado e vinculado à NFS-e (recuperado)',
          evento: rec.evento,
          procEvento: rec.evento.xml,
          recuperado: true,
          bruto,
        };
      }
      if ('erro' in falha) {
        return {
          tipo: 'pendente',
          motivo: 'sem-resposta',
          causa: causaPendencia(env?.signal, falha.erro),
        };
      }
      return {
        tipo: 'recusado',
        cStat: falha.cStat,
        xMotivo: falha.xMotivo,
        bruto: falha,
      };
    } catch (e) {
      const f = falhaSemRespostaAdaptado(e, env?.signal);
      if (f === undefined) throw e;
      return {
        tipo: 'pendente',
        motivo: 'sem-resposta',
        causa: causaPendencia(env?.signal, 'erro' in falha ? falha.erro : undefined, f),
        bruto,
      };
    }
  }

  return {
    tipo: base.tipo,
    titular: base.titular,
    emitir: base.emitir,
    assinar: base.assinar,
    retomar: base.retomar,
    fechar: base.fechar,
    get cliente() {
      return base.cliente;
    },
    substituir(ref, dps, o) {
      if (dps.substituicao === undefined) {
        return Promise.reject(new ErroDeConfiguracao('a DPS substituta precisa do grupo substituicao'));
      }
      return base.emitir(ref, dps, o);
    },
    consultar: (chave, env) => base.cliente.consultar(chave, env),
    async cancelar(pedido, env) {
      const autor = pedido.autor ?? titular;
      if (autor === undefined) {
        throw new ErroDeConfiguracao('informe o autor do cancelamento: certificado sem CNPJ/CPF');
      }
      if (env?.signal?.aborted === true) {
        throw erroCancelado(env.signal, 'cancelar');
      }
      let r: ResultadoNfse<EventoRegistrado>;
      try {
        r = await base.cliente.cancelar({ ...pedido, autor }, env);
      } catch (e) {
        const f = falhaSemRespostaAdaptado(e, env?.signal);
        if (f === undefined) throw e;
        return recuperarCancelamento(pedido.chave, { erro: f }, env);
      }
      if (r.tipo === 'autorizado') {
        return {
          tipo: 'registrado',
          cStat: r.cStat,
          xMotivo: r.xMotivo,
          evento: r.valor,
          procEvento: r.valor.xml,
          recuperado: false,
          bruto: r,
        };
      }
      if (EVENTOS_JA_REGISTRADOS.has(r.cStat)) {
        return recuperarCancelamento(pedido.chave, r, env);
      }
      return {
        tipo: 'recusado',
        cStat: r.cStat,
        xMotivo: r.xMotivo,
        bruto: r,
      };
    },
    pdf: (nfseXml) => {
      const { xmlForPdf } = prepareNfseXmlForDanfseReader(nfseXml);
      return gerarPdf(danfse(xmlForPdf));
    },
    pdfCancelado: (nfseXml, eventoXml) => {
      const isSubst = /<e105102[\s>]/.test(eventoXml);
      const { xmlForPdf } = prepareNfseXmlForDanfseReader(nfseXml);
      return gerarPdf(
        danfse(xmlForPdf, isSubst ? { substituicao: eventoXml } : { cancelamento: eventoXml }),
      );
    },
  };
}
