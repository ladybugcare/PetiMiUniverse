/**
 * Emissão NFS-e Nacional em homologação via `@sinete/sefaz-sim` (modo sim).
 *
 * Destinado ao marco funcional do Hub: emitir NFS-e de homologação pela UI
 * sem Fatia 5, sem migrations aplicadas e sem certificado real.
 *
 * - Ambiente fixo: `homologacao` (tpAmb=2).
 * - Sem persistência em tabelas fiscais (retorno efêmero para a API/UI).
 * - Sem tocar Financeiro / Caixa / Estoque.
 * - Certificados exclusivamente sintéticos do sefaz-sim.
 */

import { abrirPfx } from 'sinete/cert';
import type { Assinador, Relogio } from 'sinete/core';
import { assinarDps, montarDps, type DadosDps } from 'sinete/nfse';
import {
  certificadoSintetico,
  criarNfseSim,
  pfxSintetico,
  type CertificadoSintetico,
} from '@sinete/sefaz-sim';
import { assinarDps20261124, montarDps20261124, type DadosDps20261124 } from './buildDps20261124.js';
import {
  criarClienteNfseAdaptado,
  criarSimTransporteContratoReal,
  normalizarIdDpsConsulta,
} from './nfseAdapter.js';

export type NfseHomologSimIssueInput = {
  /**
   * DPS já resolvida pelo backend (emitente, regime, ISS, totTrib, tomador, numeração
   * durável). O simulador não completa nenhum campo tributário.
   */
  dps: DadosDps20261124;
  /** Cadastro do contribuinte no simulador (não vai para a DPS). */
  prestadorNome: string;
  municipioNome: string;
  endereco: { xLgr: string; nro: string; xBairro: string; UF: string; CEP: string };
  /** ISO fixo para testes determinísticos; default: agora. */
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
  /** XML autorizado (efêmero — não logar em produção). */
  nfseXml: string;
  /** DPS 20261124 montada a partir dos dados resolvidos (evidência de que a config chega ao XML). */
  dpsXml20261124: string;
  schemaValidated20261124: true;
  accountingPlaceholders: false;
  gate0Status: 'closed';
};

type SimContribuinte = NonNullable<Parameters<typeof criarNfseSim>[0]['contribuintes']>[number];

function criarRelogio(iso?: string): Relogio {
  if (!iso) {
    return { agora: () => new Date() };
  }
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

async function criarIdentidadeSim(
  relogio: Relogio,
  cnpj: string,
): Promise<{ titular: CertificadoSintetico; servidor: CertificadoSintetico }> {
  const ac = await certificadoSintetico({ relogio, papel: 'ac' });
  const titular = await certificadoSintetico({
    relogio,
    papel: 'titular',
    cnpj,
    emissor: ac,
    commonName: `PETMI HUB SIM:${cnpj}`,
  });
  const servidor = await certificadoSintetico({
    relogio,
    papel: 'servidor',
    emissor: ac,
    hosts: ['127.0.0.1', 'localhost'],
  });
  // Round-trip PFX em memória (sem disco) — coerente com Fatia 4 / ADR-F03 sintético
  const senha = 'PetMi@Sim#Homolog';
  const pfxBytes = pfxSintetico(titular, senha, { cadeia: [ac] });
  const lido = await abrirPfx(pfxBytes, { senha, relogio });
  if (lido.identidade.cnpj !== cnpj) {
    throw new Error('Falha no round-trip do certificado sintético (CNPJ divergente).');
  }
  return { titular, servidor };
}

function documentoDe(p: { CNPJ?: string; CPF?: string } | undefined): string | undefined {
  return p?.CNPJ ?? p?.CPF;
}

/**
 * Emite uma NFS-e de homologação contra o simulador local (sem rede governamental).
 */
export async function issueNfseHomologationSim(
  input: NfseHomologSimIssueInput,
): Promise<NfseHomologSimIssueResult> {
  const dps = input.dps;
  const cnpj = documentoDe(dps.prestador as { CNPJ?: string });
  if (!cnpj || cnpj.length !== 14) {
    throw new Error('CNPJ do prestador deve ter 14 caracteres.');
  }
  if (!/^\d{7}$/.test(dps.cLocEmi)) {
    throw new Error('cMun (IBGE) deve ter 7 dígitos.');
  }

  const relogio = criarRelogio(input.clockIso);
  const tempo = { emissao: relogio, fatoGerador: relogio };

  // Validação estrita no schema oficial 20261124 antes de qualquer certificado/transporte.
  const check20261124 = await montarDps20261124(dps, {
    ambiente: 'homologacao',
    tempo,
    verAplic: 'PetMiHubFiscal 0.1',
  });
  if (!check20261124.ok) {
    throw new Error(
      `Falha na validação XSD 20261124: ${JSON.stringify(check20261124.ocorrencias)}`,
    );
  }

  const idSim = await criarIdentidadeSim(relogio, cnpj);
  const assinador: Assinador = idSim.titular.assinador;
  // Assina no leiaute 20261124 para validar cadeia XMLDSig (envio ao sim usa leiaute 20260727 abaixo).
  await assinarDps20261124(check20261124.valor, assinador);

  const iss = dps.tributacao.issqn;
  const sim = criarNfseSim({
    relogio,
    assinador: idSim.servidor.assinador,
    ambiente: 'homologacao',
    municipios: [
      {
        cMun: dps.cLocEmi,
        nome: input.municipioNome,
        convenioDesde: '2023-01-01',
        prazoCancelamentoDias: 30,
        servicos: [
          {
            codigo: String(dps.servico.cTribNac).replace(/\D+/g, ''),
            descricao: dps.servico.xDescServ.slice(0, 120),
            // Parâmetro municipal do simulador; usa a alíquota do perfil quando informada.
            aliquotas: [{ aliquota: String(iss.pAliq ?? '2.00'), inicio: '2025-01-01' }],
          },
        ],
      },
    ],
    contribuintes: [
      {
        CNPJ: cnpj,
        xNome: input.prestadorNome,
        endereco: { ...input.endereco, cMun: dps.cLocEmi } as SimContribuinte['endereco'],
      },
    ],
  });

  const transporte = criarSimTransporteContratoReal(sim, {
    certificadoDoCliente: idSim.titular.der,
  });

  const cliente = criarClienteNfseAdaptado({
    transporte,
    ambiente: 'homologacao',
    relogio,
    assinador,
    verAplic: 'PetMiHubFiscal 0.1',
  });

  const dadosSim: DadosDps = {
    serie: dps.serie,
    nDPS: dps.nDPS,
    cLocEmi: dps.cLocEmi,
    ...(dps.substituicao === undefined ? {} : { substituicao: dps.substituicao }),
    prestador: dps.prestador as DadosDps['prestador'],
    ...(dps.tomador === undefined ? {} : { tomador: dps.tomador as DadosDps['tomador'] }),
    servico: dps.servico as DadosDps['servico'],
    valores: dps.valores as DadosDps['valores'],
    tributacao: dps.tributacao as DadosDps['tributacao'],
    ...(dps.ibsCbs === undefined
      ? {}
      : {
          ibsCbs: {
            ...dps.ibsCbs,
            finNFSe: dps.finNFSe ?? '0',
            indDest: dps.indDest ?? '0',
          } as DadosDps['ibsCbs'],
        }),
  };

  const montagem = await montarDps(dadosSim, {
    ambiente: 'homologacao',
    tempo,
    verAplic: 'PetMiHubFiscal 0.1',
  });
  if (!montagem.ok) {
    throw new Error(`Falha montarDps (sim): ${JSON.stringify(montagem.ocorrencias)}`);
  }

  const dpsAssinada = await assinarDps(montagem.valor, assinador);
  const ids = normalizarIdDpsConsulta(montagem.valor.id);

  const res = await cliente.autorizar(dpsAssinada);
  if (res.tipo !== 'autorizado') {
    throw new Error(`Simulador recusou a NFS-e: ${JSON.stringify(res)}`);
  }

  return {
    mode: 'sim',
    environment: 'homologation',
    tpAmb: 2,
    persistence: 'ephemeral_no_fiscal_tables',
    idDps45: ids.idDps45,
    idConsulta42: ids.idConsulta42,
    accessKey: res.valor.chaveAcesso,
    nNfse: res.valor.nNFSe ?? null,
    dpsXmlByteLength: Buffer.byteLength(dpsAssinada, 'utf8'),
    nfseXmlByteLength: Buffer.byteLength(res.valor.xml, 'utf8'),
    nfseXml: res.valor.xml,
    dpsXml20261124: check20261124.valor.xml,
    schemaValidated20261124: true,
    accountingPlaceholders: false,
    gate0Status: 'closed',
  };
}
