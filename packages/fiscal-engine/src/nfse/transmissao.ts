/**
 * Transmissão NFS-e com identidade durável (homologação).
 *
 * O backend persiste a DPS assinada antes do HTTP; aqui só se decide o desfecho:
 * - tentativa que pode ter chegado à SEFIN → consulta pelo Id da DPS antes de reenviar
 *   os MESMOS bytes (nunca há nova identidade);
 * - recusa definitiva → `recusado` com cStat/xMotivo reais;
 * - sem resposta / consulta indefinida → `desconhecido` (a próxima tentativa consulta).
 *
 * Eventos (cancelamento e101101, substituição e105102) sempre voltam com o XML
 * original da SEFIN; sem XML não há evento.
 */

import { abrirPfx } from 'sinete/cert';
import type { Assinador, Relogio } from 'sinete/core';
import {
  assinarDps,
  montarDps,
  recuperarEventoRegistrado,
  type ClienteNfse,
  type DadosDps,
  type EventoRegistrado,
} from 'sinete/nfse';
import { certificadoSintetico, criarNfseSim, pfxSintetico } from '@sinete/sefaz-sim';
import { assinarDps20261124, montarDps20261124, type DadosDps20261124 } from './buildDps20261124.js';
import {
  criarClienteNfseAdaptado,
  criarSimTransporteContratoReal,
  normalizarIdDpsConsulta,
  resolverEnvioSemRespostaAdaptado,
  type ContratoSimInterceptor,
} from './nfseAdapter.js';

export type DpsAssinadaComId = { idDps45: string; idConsulta42: string; xml: string };

/** Sessão de homologação: cliente HTTP + montagem/assinatura no leiaute aceito pelo destino. */
export type SessaoNfseHomologacao = {
  cliente: ClienteNfse;
  relogio: Relogio;
  leiaute: '20261124' | 'sim-20260727';
  /** CNPJ do certificado (autor de eventos). */
  titularCnpj: string;
  montarEAssinar(dados: DadosDps20261124): Promise<DpsAssinadaComId>;
};

export type DesfechoTransmissao =
  | {
      tipo: 'autorizado';
      chaveAcesso: string;
      nNFSe: string | null;
      xml: string;
      cStat: string | null;
      xMotivo: string | null;
      /** true quando a NFS-e foi localizada por consulta (tentativa anterior chegou). */
      recuperado: boolean;
    }
  | { tipo: 'recusado'; cStat: string; xMotivo: string }
  | { tipo: 'desconhecido'; motivo: string }
  | { tipo: 'divergente'; chaveAcesso: string; motivo: string };

const CSTAT_CONSULTAR = new Set(['E0014']);
const CSTAT_TRANSITORIO = new Set(['E9999']);

function descreverErro(e: unknown): string {
  if (e instanceof Error) {
    const code = (e as { code?: unknown }).code;
    return `${typeof code === 'string' ? `${code}: ` : ''}${e.message}`.slice(0, 300);
  }
  return 'erro_desconhecido';
}

async function consultarAntesDeReenviar(
  cliente: ClienteNfse,
  xml: string,
  anterior: Awaited<ReturnType<ClienteNfse['autorizar']>> | undefined,
): Promise<DesfechoTransmissao | { tipo: 'reenviar' }> {
  let r;
  try {
    r = await resolverEnvioSemRespostaAdaptado(cliente, xml, anterior);
  } catch (e) {
    return { tipo: 'desconhecido', motivo: `consulta sem resposta: ${descreverErro(e)}` };
  }
  switch (r.acao) {
    case 'concluida':
      return {
        tipo: 'autorizado',
        chaveAcesso: r.chaveAcesso,
        nNFSe: r.resultado.valor.nNFSe ?? null,
        xml: r.nfse.xml,
        cStat: r.resultado.cStat ?? null,
        xMotivo: r.resultado.xMotivo ?? null,
        recuperado: true,
      };
    case 'reenviar':
      return { tipo: 'reenviar' };
    case 'divergente':
      return {
        tipo: 'divergente',
        chaveAcesso: r.chaveAcesso,
        motivo: 'existe NFS-e para este Id de DPS com conteúdo diferente (DigestValue)',
      };
    default:
      return { tipo: 'desconhecido', motivo: r.motivo };
  }
}

/**
 * Transmite a DPS assinada já persistida. `tentativaAnteriorPodeTerChegado` = houve
 * tentativa anterior sem desfecho registrado (lease expirado, unknown_outcome, crash).
 */
export async function transmitirDpsAssinada(
  cliente: ClienteNfse,
  xml: string,
  opcoes: { tentativaAnteriorPodeTerChegado: boolean },
): Promise<DesfechoTransmissao> {
  if (opcoes.tentativaAnteriorPodeTerChegado) {
    const consulta = await consultarAntesDeReenviar(cliente, xml, undefined);
    if (consulta.tipo !== 'reenviar') return consulta;
  }

  let r: Awaited<ReturnType<ClienteNfse['autorizar']>>;
  try {
    r = await cliente.autorizar(xml);
  } catch (e) {
    // Qualquer falha depois de iniciar o HTTP pode ter chegado à SEFIN.
    return { tipo: 'desconhecido', motivo: `envio sem resposta: ${descreverErro(e)}` };
  }
  if (r.tipo === 'autorizado') {
    return {
      tipo: 'autorizado',
      chaveAcesso: r.valor.chaveAcesso,
      nNFSe: r.valor.nNFSe ?? null,
      xml: r.valor.xml,
      cStat: r.cStat ?? null,
      xMotivo: r.xMotivo ?? null,
      recuperado: false,
    };
  }
  if (CSTAT_CONSULTAR.has(r.cStat)) {
    const consulta = await consultarAntesDeReenviar(cliente, xml, r);
    if (consulta.tipo === 'reenviar') {
      return { tipo: 'desconhecido', motivo: `${r.cStat} sem NFS-e localizada na consulta` };
    }
    return consulta;
  }
  if (CSTAT_TRANSITORIO.has(r.cStat)) {
    return { tipo: 'desconhecido', motivo: `${r.cStat} ${r.xMotivo}`.trim() };
  }
  return { tipo: 'recusado', cStat: r.cStat, xMotivo: r.xMotivo };
}

export type EventoNfse = {
  tpEvento: string;
  nSeqEvento: number;
  xml: string;
  id: string;
  dhProc: string | null;
};

function eventoDe(ev: EventoRegistrado): EventoNfse {
  return {
    tpEvento: String(ev.tpEvento),
    nSeqEvento: Number(ev.nSeqEvento || 1),
    xml: ev.xml,
    id: ev.id,
    dhProc: ev.dhProc || null,
  };
}

/** Busca na SEFIN o evento registrado (XML original). `null` = SEFIN respondeu sem o evento. */
export async function recuperarEventoNfse(
  cliente: ClienteNfse,
  chave: string,
  tpEvento: '101101' | '105102',
  nSeqEvento = 1,
): Promise<EventoNfse | null> {
  const r = await recuperarEventoRegistrado(cliente, chave, tpEvento, nSeqEvento);
  return r.registrado ? eventoDe(r.evento) : null;
}

export type DesfechoCancelamento =
  | { tipo: 'registrado'; evento: EventoNfse; cStat: string | null; xMotivo: string | null; recuperado: boolean }
  | { tipo: 'recusado'; cStat: string; xMotivo: string }
  | { tipo: 'desconhecido'; motivo: string };

/** Cancelamento e101101: o evento só existe com o XML devolvido (ou recuperado) da SEFIN. */
export async function cancelarNfse(
  cliente: ClienteNfse,
  pedido: { chave: string; cMotivo: '1' | '2' | '9'; xMotivo: string; autorCnpj: string },
): Promise<DesfechoCancelamento> {
  const recuperar = async (motivoFalha: string): Promise<DesfechoCancelamento | null> => {
    try {
      const ev = await recuperarEventoNfse(cliente, pedido.chave, '101101', 1);
      return ev
        ? { tipo: 'registrado', evento: ev, cStat: null, xMotivo: null, recuperado: true }
        : null;
    } catch (e) {
      return { tipo: 'desconhecido', motivo: `${motivoFalha}; consulta de eventos: ${descreverErro(e)}` };
    }
  };

  let r: Awaited<ReturnType<ClienteNfse['cancelar']>>;
  try {
    r = await cliente.cancelar({
      chave: pedido.chave,
      cMotivo: pedido.cMotivo,
      xMotivo: pedido.xMotivo,
      autor: { CNPJ: pedido.autorCnpj },
    });
  } catch (e) {
    const motivo = `pedido sem resposta: ${descreverErro(e)}`;
    return (await recuperar(motivo)) ?? { tipo: 'desconhecido', motivo };
  }
  if (r.tipo === 'autorizado') {
    return {
      tipo: 'registrado',
      evento: eventoDe(r.valor),
      cStat: r.cStat ?? null,
      xMotivo: r.xMotivo ?? null,
      recuperado: false,
    };
  }
  if (r.cStat === 'E0840') {
    const rec = await recuperar(`${r.cStat} ${r.xMotivo}`);
    if (rec) return rec;
  }
  return { tipo: 'recusado', cStat: r.cStat, xMotivo: r.xMotivo };
}

/** Sessão real (Produção Restrita): leiaute 20261124. */
export function criarSessaoNfseHomologacao(opcoes: {
  cliente: ClienteNfse;
  relogio: Relogio;
  assinador: Assinador;
  titularCnpj: string;
}): SessaoNfseHomologacao {
  const tempo = { emissao: opcoes.relogio, fatoGerador: opcoes.relogio };
  return {
    cliente: opcoes.cliente,
    relogio: opcoes.relogio,
    leiaute: '20261124',
    titularCnpj: opcoes.titularCnpj,
    async montarEAssinar(dados) {
      const m = await montarDps20261124(dados, { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubFiscal 0.1' });
      if (!m.ok) {
        throw Object.assign(new Error('DPS não passou na validação XSD 20261124'), {
          code: 'dps_invalida',
          ocorrencias: m.ocorrencias,
        });
      }
      const ids = normalizarIdDpsConsulta(m.valor.id);
      return { idDps45: ids.idDps45, idConsulta42: ids.idConsulta42, xml: await assinarDps20261124(m.valor, opcoes.assinador) };
    },
  };
}

function relogioFixo(iso?: string): Relogio {
  if (!iso) return { agora: () => new Date() };
  const base = new Date(iso).getTime();
  let offset = 0;
  return {
    agora: () => {
      const d = new Date(base + offset);
      offset += 1000;
      return d;
    },
  };
}

type SimContribuinte = NonNullable<Parameters<typeof criarNfseSim>[0]['contribuintes']>[number];

/**
 * Sessão contra o `@sinete/sefaz-sim` (certificados sintéticos, sem rede governamental).
 * Valida a DPS no XSD 20261124 e envia no leiaute aceito pelo simulador. Usada em testes
 * de integração do orquestrador (retries, perda de resposta, eventos).
 */
export async function criarSessaoNfseSimHomologacao(opcoes: {
  cnpj: string;
  prestadorNome: string;
  municipio: { cMun: string; nome: string };
  endereco: { xLgr: string; nro: string; xBairro: string; UF: string; CEP: string };
  servicos: Array<{ codigo: string; descricao: string; aliquota: string }>;
  clockIso?: string;
  interceptor?: ContratoSimInterceptor;
}): Promise<SessaoNfseHomologacao> {
  const relogio = relogioFixo(opcoes.clockIso);
  const ac = await certificadoSintetico({ relogio, papel: 'ac' });
  const titular = await certificadoSintetico({
    relogio,
    papel: 'titular',
    cnpj: opcoes.cnpj,
    emissor: ac,
    commonName: `PETMI HUB SIM:${opcoes.cnpj}`,
  });
  const servidor = await certificadoSintetico({ relogio, papel: 'servidor', emissor: ac, hosts: ['127.0.0.1', 'localhost'] });
  const senha = 'PetMi@Sim#Homolog';
  const lido = await abrirPfx(pfxSintetico(titular, senha, { cadeia: [ac] }), { senha, relogio });
  if (lido.identidade.cnpj !== opcoes.cnpj) {
    throw new Error('Falha no round-trip do certificado sintético (CNPJ divergente).');
  }

  const sim = criarNfseSim({
    relogio,
    assinador: servidor.assinador,
    ambiente: 'homologacao',
    municipios: [
      {
        cMun: opcoes.municipio.cMun,
        nome: opcoes.municipio.nome,
        convenioDesde: '2023-01-01',
        prazoCancelamentoDias: 30,
        servicos: opcoes.servicos.map((s) => ({
          codigo: s.codigo,
          descricao: s.descricao.slice(0, 120),
          aliquotas: [{ aliquota: s.aliquota, inicio: '2025-01-01' }],
        })),
      },
    ],
    contribuintes: [
      {
        CNPJ: opcoes.cnpj,
        xNome: opcoes.prestadorNome,
        endereco: { ...opcoes.endereco, cMun: opcoes.municipio.cMun } as SimContribuinte['endereco'],
      },
    ],
  });
  const transporte = criarSimTransporteContratoReal(sim, {
    certificadoDoCliente: titular.der,
    ...(opcoes.interceptor ? { interceptor: opcoes.interceptor } : {}),
  });
  const cliente = criarClienteNfseAdaptado({
    transporte,
    ambiente: 'homologacao',
    relogio,
    assinador: titular.assinador,
    verAplic: 'PetMiHubFiscal 0.1',
  });
  const tempo = { emissao: relogio, fatoGerador: relogio };

  return {
    cliente,
    relogio,
    leiaute: 'sim-20260727',
    titularCnpj: opcoes.cnpj,
    async montarEAssinar(dados) {
      const check = await montarDps20261124(dados, { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubFiscal 0.1' });
      if (!check.ok) {
        throw Object.assign(new Error('DPS não passou na validação XSD 20261124'), {
          code: 'dps_invalida',
          ocorrencias: check.ocorrencias,
        });
      }
      const dadosSim: DadosDps = {
        serie: dados.serie,
        nDPS: dados.nDPS,
        cLocEmi: dados.cLocEmi,
        ...(dados.substituicao === undefined ? {} : { substituicao: dados.substituicao }),
        prestador: dados.prestador as DadosDps['prestador'],
        ...(dados.tomador === undefined ? {} : { tomador: dados.tomador as DadosDps['tomador'] }),
        servico: dados.servico as DadosDps['servico'],
        valores: dados.valores as DadosDps['valores'],
        tributacao: dados.tributacao as DadosDps['tributacao'],
      };
      const m = await montarDps(dadosSim, { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubFiscal 0.1' });
      if (!m.ok) {
        throw Object.assign(new Error('DPS não passou na validação do leiaute do simulador'), {
          code: 'dps_invalida',
          ocorrencias: m.ocorrencias,
        });
      }
      const ids = normalizarIdDpsConsulta(m.valor.id);
      return { idDps45: ids.idDps45, idConsulta42: ids.idConsulta42, xml: await assinarDps(m.valor, titular.assinador) };
    },
  };
}
