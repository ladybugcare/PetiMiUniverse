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
  cnpj: string;
  im?: string;
  xNome: string;
  cMun: string;
  xMun?: string;
  uf?: 'SP';
  cep?: string;
  cTribNac: string;
  xDescServ: string;
  /** Decimal lexical XSD, ex. "120.00". */
  vServ: string;
  serie?: string;
  nDPS?: string;
  tomador: {
    cpf?: string;
    cnpj?: string;
    xNome: string;
  };
  opSimpNac?: '1' | '2' | '3';
  regApTribSN?: '1' | '2' | '3';
  incluirIbsCbs?: boolean;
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
  schemaValidated20261124: true;
  accountingPlaceholders: true;
  gate0Status: 'closed';
};

function digitsOnly(value: string): string {
  return value.replace(/\D+/g, '');
}

function assertCnpj(cnpj: string): string {
  const d = digitsOnly(cnpj);
  if (d.length !== 14) {
    throw new Error('CNPJ do prestador deve ter 14 dígitos.');
  }
  return d;
}

function assertCmun(cMun: string): string {
  const d = digitsOnly(cMun);
  if (d.length !== 7) {
    throw new Error('cMun (IBGE) deve ter 7 dígitos.');
  }
  return d;
}

function assertCtribNac(code: string): string {
  const d = digitsOnly(code);
  if (d.length !== 6) {
    throw new Error('cTribNac deve ter 6 dígitos.');
  }
  return d;
}

function assertVServ(v: string): string {
  const normalized = v.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    throw new Error('vServ inválido (use decimal lexical XSD, ex. 120.00).');
  }
  const [intPart, frac = ''] = normalized.split('.');
  return `${intPart}.${frac.padEnd(2, '0').slice(0, 2)}`;
}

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

/**
 * Emite uma NFS-e de homologação contra o simulador local (sem rede governamental).
 */
export async function issueNfseHomologationSim(
  input: NfseHomologSimIssueInput,
): Promise<NfseHomologSimIssueResult> {
  const cnpj = assertCnpj(input.cnpj);
  const cMun = assertCmun(input.cMun);
  const cTribNac = assertCtribNac(input.cTribNac);
  const vServ = assertVServ(input.vServ);
  const opSimpNac = input.opSimpNac ?? '3';
  const serie = (input.serie ?? '1').replace(/\D+/g, '') || '1';
  const nDPS =
    input.nDPS?.replace(/\D+/g, '') ||
    String((Math.floor(Date.now() / 1000) % 899_999) + 100_000);
  const xMun = input.xMun ?? 'Sao Paulo';
  const uf = input.uf ?? 'SP';
  const cep = digitsOnly(input.cep ?? '01310100');

  const tomadorCpf = input.tomador.cpf ? digitsOnly(input.tomador.cpf) : undefined;
  const tomadorCnpj = input.tomador.cnpj ? digitsOnly(input.tomador.cnpj) : undefined;
  if (!tomadorCpf && !tomadorCnpj) {
    throw new Error('Informe CPF ou CNPJ do tomador.');
  }
  if (tomadorCpf && tomadorCpf.length !== 11) {
    throw new Error('CPF do tomador deve ter 11 dígitos.');
  }
  if (tomadorCnpj && tomadorCnpj.length !== 14) {
    throw new Error('CNPJ do tomador deve ter 14 dígitos.');
  }

  const relogio = criarRelogio(input.clockIso);
  const tempo = { emissao: relogio, fatoGerador: relogio };
  const idSim = await criarIdentidadeSim(relogio, cnpj);
  const assinador: Assinador = idSim.titular.assinador;

  const sim = criarNfseSim({
    relogio,
    assinador: idSim.servidor.assinador,
    ambiente: 'homologacao',
    municipios: [
      {
        cMun,
        nome: xMun,
        convenioDesde: '2023-01-01',
        prazoCancelamentoDias: 30,
        servicos: [
          {
            codigo: cTribNac,
            descricao: 'Servico homologacao Hub (placeholder tecnico)',
            aliquotas: [{ aliquota: '2.00', inicio: '2025-01-01' }],
          },
        ],
      },
    ],
    contribuintes: [
      {
        CNPJ: cnpj,
        xNome: input.xNome,
        endereco: {
          xLgr: 'Avenida Paulista',
          nro: '1000',
          xBairro: 'Bela Vista',
          cMun,
          UF: uf,
          CEP: cep,
        },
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

  const dados20261124: DadosDps20261124 = {
    serie,
    nDPS,
    cLocEmi: cMun,
    finNFSe: '0',
    indDest: '0',
    prestador: {
      CNPJ: cnpj,
      ...(input.im ? { IM: input.im } : {}),
      regTrib: {
        opSimpNac,
        ...(opSimpNac === '3' ? { regApTribSN: input.regApTribSN ?? '1' } : {}),
        regEspTrib: '0',
      },
    },
    tomador: (
      tomadorCpf
        ? { CPF: tomadorCpf, xNome: input.tomador.xNome }
        : { CNPJ: tomadorCnpj as string, xNome: input.tomador.xNome }
    ) as DadosDps20261124['tomador'],
    servico: {
      local: { cLocPrestacao: cMun },
      cTribNac,
      xDescServ: input.xDescServ,
    },
    valores: { vServ },
    tributacao: {
      issqn: { tribISSQN: '1', tpRetISSQN: '1' },
      totTrib:
        opSimpNac === '3'
          ? { pTotTribSN: '6.00' }
          : opSimpNac === '2'
            ? { indTotTrib: '0' }
            : { pTotTrib: { pTotTribFed: '13.45', pTotTribEst: '0.00', pTotTribMun: '2.00' } },
    },
    ...((input.incluirIbsCbs ?? true)
      ? {
          ibsCbs: {
            indFinal: '1' as const,
            cIndOp: '100301',
            classificacao: { CST: '000', cClassTrib: '000001' },
          },
        }
      : {}),
  };

  // Validação estrita no schema oficial 20261124 (mesmo no caminho sim)
  const check20261124 = await montarDps20261124(dados20261124, {
    ambiente: 'homologacao',
    tempo,
    verAplic: 'PetMiHubFiscal 0.1',
  });
  if (!check20261124.ok) {
    throw new Error(
      `Falha na validação XSD 20261124: ${JSON.stringify(check20261124.ocorrencias)}`,
    );
  }
  // Assina no leiaute 20261124 para validar cadeia XMLDSig (envio ao sim usa leiaute 20260727 abaixo).
  await assinarDps20261124(check20261124.valor, assinador);

  const dadosSim: DadosDps = {
    serie,
    nDPS,
    cLocEmi: cMun,
    prestador: dados20261124.prestador as DadosDps['prestador'],
    tomador: (
      tomadorCpf
        ? { CPF: tomadorCpf, xNome: input.tomador.xNome }
        : { CNPJ: tomadorCnpj as string, xNome: input.tomador.xNome }
    ) as DadosDps['tomador'],
    servico: {
      local: { cLocPrestacao: cMun },
      cTribNac,
      xDescServ: input.xDescServ,
    },
    valores: { vServ },
    tributacao: dados20261124.tributacao as DadosDps['tributacao'],
    ...((input.incluirIbsCbs ?? true)
      ? {
          ibsCbs: {
            finNFSe: '0' as const,
            indFinal: '1' as const,
            cIndOp: '100301',
            indDest: '0' as const,
            classificacao: { CST: '000', cClassTrib: '000001' },
          },
        }
      : {}),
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
    schemaValidated20261124: true,
    accountingPlaceholders: true,
    gate0Status: 'closed',
  };
}
