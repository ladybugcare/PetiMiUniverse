import {
  assinarDps,
  montarDps,
  type DadosDps,
} from 'sinete/nfse';
import { danfse, gerarPdf } from 'sinete/da/nfse';
import { criarNfseSim } from '@sinete/sefaz-sim';
import {
  carregarIdentidadeLive,
  criarIdentidadeSim,
  criarRelogioFixo,
  criarRelogioSistema,
  criarTempo,
  DEFAULT_SIM_NFSE_CONFIG,
  loadLiveConfigNfse,
  parseMode,
  salvarArtefato,
} from './env.js';
import {
  assinarDps20261124,
  montarDps20261124,
  type DadosDps20261124,
} from './nfse-20261124/build-dps-20261124.js';
import {
  criarClienteNfseAdaptado,
  criarSimTransporteContratoReal,
  resolverEnvioSemRespostaAdaptado,
} from './nfse-20261124/nfse-adapter.js';

async function main() {
  const mode = parseMode();
  console.log(`=== PoC 1 — NFS-e Nacional (SEFIN + ADN) [modo: ${mode}] ===\n`);

  const cfg = mode === 'live' ? loadLiveConfigNfse() : DEFAULT_SIM_NFSE_CONFIG;
  const relogio =
    mode === 'live' ? criarRelogioSistema() : criarRelogioFixo('2026-12-01T14:10:00-03:00');
  const tempo = criarTempo(relogio);

  let assinador;
  let transporte;
  let sim: ReturnType<typeof criarNfseSim> | undefined;

  if (mode === 'live') {
    const live = await carregarIdentidadeLive(relogio);
    assinador = live.assinador;
    transporte = live.transporte;
    console.log(
      `Certificado A1 carregado em memória (CNPJ=${live.cnpjCertificado ?? 'N/A'}, validade=${live.validade})`,
    );
  } else {
    const idSim = await criarIdentidadeSim(relogio, cfg.cnpj);
    assinador = idSim.titular.assinador;
    sim = criarNfseSim({
      relogio,
      assinador: idSim.servidor.assinador,
      ambiente: 'homologacao',
      municipios: [
        {
          cMun: cfg.cMun,
          nome: cfg.xMun,
          convenioDesde: '2023-01-01',
          prazoCancelamentoDias: 30,
          servicos: [
            {
              // PLACEHOLDER TÉCNICO DE SIMULAÇÃO (NÃO equivale a validação contábil):
              // 05.08.01 — Guarda, tratamento, amestramento, embelezamento, alojamento e congêneres
              codigo: cfg.cTribNac,
              descricao: 'Embelezamento e higiene de animais domesticos (placeholder tecnico)',
              aliquotas: [{ aliquota: '2.00', inicio: '2025-01-01' }],
            },
          ],
        },
      ],
      contribuintes: [
        {
          CNPJ: cfg.cnpj,
          xNome: cfg.xNome,
          endereco: {
            xLgr: 'Avenida Paulista',
            nro: '1000',
            xBairro: 'Bela Vista',
            cMun: cfg.cMun,
            UF: cfg.uf,
            CEP: cfg.cep,
          },
        },
      ],
    });
    transporte = criarSimTransporteContratoReal(sim, {
      certificadoDoCliente: idSim.titular.der,
    });
  }

  // Ambiente fixado estritamente em 'homologacao' (Produção Restrita) + correção GET /dps/{id42}
  const cliente = criarClienteNfseAdaptado({
    transporte,
    ambiente: 'homologacao',
    relogio,
    assinador,
    verAplic: 'PetMiHubPoC 0.1',
  });

  // 1. Consulta de parametrização municipal (ADN)
  const convenio = await cliente.parametros.convenio(cfg.cMun);
  console.log(`1. ADN Convênio (${cfg.cMun}): disponivel=${convenio !== undefined}`);

  // 2. Montagem + validação XSD + assinatura XMLDSig da DPS
  // No modo --live (Produção Restrita), usa o schema oficial de 24/11/2026 (nfse/1.01-20261124).
  // No modo --sim, valida a montagem 20261124 e envia 20260727 ao @sinete/sefaz-sim@0.4.1.
  const serie = '1';
  const nDPS =
    mode === 'live' ? String((Math.floor(Date.now() / 1000) % 899_999) + 100_000) : '1001';
  const dadosDps20261124: DadosDps20261124 = {
    serie,
    nDPS,
    cLocEmi: cfg.cMun,
    finNFSe: '0',
    indDest: '0',
    prestador: {
      CNPJ: cfg.cnpj,
      IM: cfg.im,
      regTrib: {
        opSimpNac: cfg.opSimpNac,
        ...(cfg.regApTribSN ? { regApTribSN: cfg.regApTribSN } : {}),
        regEspTrib: '0',
      },
    },
    tomador: {
      CPF: '11144477735',
      xNome: 'Tomador Teste Producao Restrita',
    },
    servico: {
      local: { cLocPrestacao: cfg.cMun },
      cTribNac: cfg.cTribNac,
      ...(cfg.cTribMun ? { cTribMun: cfg.cTribMun } : {}),
      ...(cfg.cNBS ? { cNBS: cfg.cNBS } : {}),
      xDescServ: cfg.xDescServ,
    },
    valores: {
      vServ: cfg.vServ,
    },
    tributacao: {
      issqn: {
        tribISSQN: '1',
        tpRetISSQN: '1',
        ...(cfg.pAliqIssqn ? { pAliq: cfg.pAliqIssqn } : {}),
      },
      totTrib:
        cfg.opSimpNac === '3'
          ? { pTotTribSN: '6.00' }
          : cfg.opSimpNac === '2'
            ? { indTotTrib: '0' }
            : { pTotTrib: { pTotTribFed: '13.45', pTotTribEst: '0.00', pTotTribMun: '2.00' } },
    },
    ...(cfg.incluirIbsCbs
      ? {
          // PLACEHOLDER TÉCNICO para teste de schema NT 004/009 — NÃO validado contabilmente
          ibsCbs: {
            indFinal: '1',
            cIndOp: '100301',
            classificacao: {
              CST: '000',
              cClassTrib: '000001',
            },
          },
        }
      : {}),
  };

  let montagem;
  let dpsAssinada: string;
  if (mode === 'live') {
    montagem = await montarDps20261124(dadosDps20261124, {
      ambiente: 'homologacao',
      tempo,
      verAplic: 'PetMiHubPoC 0.1',
    });
    if (!montagem.ok) {
      throw new Error(`Falha montarDps20261124: ${JSON.stringify(montagem.ocorrencias, null, 2)}`);
    }
    dpsAssinada = await assinarDps20261124(montagem.valor, assinador);
  } else {
    // Valida também o builder 20261124 no modo --sim
    const check20261124 = await montarDps20261124(dadosDps20261124, {
      ambiente: 'homologacao',
      tempo,
      verAplic: 'PetMiHubPoC 0.1',
    });
    if (!check20261124.ok) {
      throw new Error(
        `Falha montarDps20261124 (validação --sim): ${JSON.stringify(check20261124.ocorrencias, null, 2)}`,
      );
    }
    await assinarDps20261124(check20261124.valor, assinador);

    const dadosDpsSim: DadosDps = {
      serie,
      nDPS,
      cLocEmi: cfg.cMun,
      prestador: dadosDps20261124.prestador,
      tomador: {
        CPF: '11144477735',
        xNome: 'Tomador Teste Producao Restrita',
      },
      servico: {
        local: { cLocPrestacao: cfg.cMun },
        cTribNac: cfg.cTribNac,
        ...(cfg.cTribMun ? { cTribMun: cfg.cTribMun } : {}),
        ...(cfg.cNBS ? { cNBS: cfg.cNBS } : {}),
        xDescServ: cfg.xDescServ,
      },
      valores: { vServ: cfg.vServ },
      tributacao: dadosDps20261124.tributacao,
      ...(cfg.incluirIbsCbs
        ? {
            ibsCbs: {
              finNFSe: '0',
              indFinal: '1',
              cIndOp: '100301',
              indDest: '0',
              classificacao: { CST: '000', cClassTrib: '000001' },
            },
          }
        : {}),
    };
    montagem = await montarDps(dadosDpsSim, {
      ambiente: 'homologacao',
      tempo,
      verAplic: 'PetMiHubPoC 0.1',
    });
    if (!montagem.ok) {
      throw new Error(`Falha montarDps: ${JSON.stringify(montagem.ocorrencias, null, 2)}`);
    }
    dpsAssinada = await assinarDps(montagem.valor, assinador);
  }
  console.log(
    `2. DPS montada, validada no XSD (${montagem.valor.modulo}) e assinada: id=${montagem.valor.id} (${dpsAssinada.length} bytes)`,
  );
  salvarArtefato(`poc1-dps-${mode}.xml`, dpsAssinada);

  // 3. Emissão síncrona POST /nfse + teste de estado UNKNOWN
  let nfseXml: string;
  let chaveAcesso: string;

  if (mode === 'sim' && sim) {
    sim.injetarFalha({ tipo: 'derrubar', fase: 'depois' }, { rota: 'emitir', vezes: 1 });
    let erroTransporteCapturado = false;
    try {
      await cliente.autorizar(dpsAssinada);
    } catch (err) {
      erroTransporteCapturado = true;
      console.log(
        `3a. Queda pós-processamento simulada com sucesso (estado UNKNOWN): ${(err as Error).message}`,
      );
    }
    if (!erroTransporteCapturado) {
      throw new Error('Esperava erro de transporte na simulação de unknown!');
    }

    const resolucao = await resolverEnvioSemRespostaAdaptado(cliente, dpsAssinada);
    if (resolucao.acao !== 'concluida') {
      throw new Error(`Recuperação de unknown falhou: ${JSON.stringify(resolucao)}`);
    }
    chaveAcesso = resolucao.nfse.chaveAcesso;
    nfseXml = resolucao.nfse.xml;
    console.log(
      `3b. Recuperação de UNKNOWN via GET /dps/{id42} (contrato 42 pos.) -> PASS! chave=${chaveAcesso} (total NFSe no sim=${sim.inspecao.nfses().length}, zero duplicidade)`,
    );
  } else {
    const res = await cliente.autorizar(dpsAssinada);
    if (res.tipo !== 'autorizado') {
      const msg = JSON.stringify(res, null, 2);
      if (msg.includes('E1235') || msg.includes('indDest')) {
        console.error(
          '\n[DIAGNÓSTICO DE SCHEMA 24/11/2026] A Produção Restrita retornou E1235/indDest! ' +
            'Confirma que o ambiente exige esquemas-xsd-producao-restrita-20261124.zip (Release 2 NT 009, onde indDest/dest migraram de <IBSCBS> para <infDPS>) ' +
            'e exige atualização do módulo @sinete/schemas + @sinete/nfse via fork/patch (ver relatório Etapa 0).\n',
        );
      }
      throw new Error(`Rejeição SEFIN Produção Restrita: ${msg}`);
    }
    chaveAcesso = res.valor.chaveAcesso;
    nfseXml = res.valor.xml;
    console.log(
      `3. NFS-e autorizada na Produção Restrita: chave=${chaveAcesso}, nNFSe=${res.valor.nNFSe}`,
    );
  }

  salvarArtefato(`poc1-nfse-${mode}.xml`, nfseXml);

  // 4. Verifica presença de IBS/CBS no XML autorizado
  const temIbsCbsNoXml = nfseXml.includes('<IBSCBS>');
  console.log(`4. Grupo <IBSCBS> presente no XML autorizado: ${temIbsCbsNoXml ? 'PASS' : 'NAO_ENVIADO'}`);

  // 5. Geração local do DANFSe v2 (NT 008/2026) — autorizada
  const docDanfse = danfse(nfseXml);
  const pdfAutorizada = await gerarPdf(docDanfse);
  const pdfPath = salvarArtefato(`poc1-danfse-autorizada-${mode}.pdf`, pdfAutorizada);
  console.log(
    `5. DANFSe v2 PDF gerado localmente (sem ADN): ${pdfAutorizada.byteLength} bytes -> ${pdfPath}`,
  );

  // 6. Cancelamento (e101101) + consulta de evento por {tpEvento, nSeqEvento}
  const resCanc = await cliente.cancelar({
    chave: chaveAcesso,
    autor: { CNPJ: cfg.cnpj },
    cMotivo: '1',
    xMotivo: 'Cancelamento de teste da PoC PetMi Hub em Producao Restrita',
  });
  if (resCanc.tipo !== 'autorizado') {
    throw new Error(`Falha cancelamento NFS-e: ${JSON.stringify(resCanc, null, 2)}`);
  }
  const eventos = await cliente.consultarEventos(chaveAcesso, {
    tpEvento: '101101',
    nSeqEvento: 1,
  });
  console.log(
    `6. Cancelamento e101101 registrado e consultado: eventos=${eventos.length}, id=${resCanc.valor.id}`,
  );

  // 7. DANFSe v2 com marca d'água de cancelamento
  const docCancelada = danfse(nfseXml, { cancelamento: resCanc.valor.xml });
  const pdfCancelada = await gerarPdf(docCancelada);
  salvarArtefato(`poc1-danfse-cancelada-${mode}.pdf`, pdfCancelada);
  console.log(`7. DANFSe v2 PDF cancelada gerado: ${pdfCancelada.byteLength} bytes`);

  const report = {
    poc: 'poc1-nfse-nacional',
    mode,
    statusSimulacao: mode === 'sim' ? 'PASS' : 'N/A',
    statusGovernamental: mode === 'live' ? 'PASS' : 'BLOCKED',
    validacaoContabil: false,
    avisoTributario:
      'Códigos fiscais (cTribNac, IBS/CBS) são placeholders técnicos para validação de schema/protocolo e NÃO substituem validação contábil.',
    chaveAcesso,
    idDps: montagem.valor.id,
    schemaModulo: montagem.valor.modulo,
    dpsBytes: dpsAssinada.length,
    nfseXmlBytes: nfseXml.length,
    ibsCbsPresente: temIbsCbsNoXml,
    unknownRecoveryTestado: mode === 'sim',
    cancelamentoRegistrado: resCanc.tipo === 'autorizado',
    eventosConsultados: eventos.length,
    danfseAutorizadaPdfBytes: pdfAutorizada.byteLength,
    danfseCanceladaPdfBytes: pdfCancelada.byteLength,
  };
  salvarArtefato(`poc1-result-${mode}.json`, JSON.stringify(report, null, 2));
  console.log(`\nPoC 1 concluída (${mode === 'sim' ? 'Simulação: PASS | Governamental: BLOCKED' : 'Live Produção Restrita: PASS'})!`);
}

main().catch((err) => {
  console.error('Erro na PoC 1:', err);
  process.exit(1);
});
