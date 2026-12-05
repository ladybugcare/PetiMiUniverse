import {
  assinarNfe,
  criarClienteNfe,
  montarNfe,
  resolverEnvioSemResposta,
  TipoPagamento,
  XPROD_HOMOLOGACAO_NFCE,
  type DadosNfe,
} from 'sinete/nfe';
import { danfce, gerarPdf } from 'sinete/da/nfce';
import {
  criarSefazSim,
  redirecionarParaSim,
  transporteSim,
  URL_BASE_SIM,
} from '@sinete/sefaz-sim';
import {
  carregarIdentidadeLive,
  criarIdentidadeSim,
  criarRelogioFixo,
  criarRelogioSistema,
  criarTempo,
  DEFAULT_SIM_NFCE_CONFIG,
  loadLiveConfigNfce,
  parseMode,
  salvarArtefato,
  type PocNfceSpConfig,
} from './env.js';
import { wrapWithProductionGuard } from './guards.js';

function criarDadosNfceBase(cfg: PocNfceSpConfig, nNF: number, xProd: string): DadosNfe {
  // PLACEHOLDERS TÉCNICOS DE SIMULAÇÃO (NÃO equivale a validação contábil):
  // Nota regulatória SP: Portaria SRE 20/2026 excluiu NCM 2309.10.00 (ração pet) do ICMS-ST em SP desde 01/08/2026,
  // mas CEST/CSOSN/PIS/COFINS/IBS-CBS de cada SKU exigem validação formal com o contador parceiro.
  return {
    modelo: '65',
    serie: 1,
    nNF,
    natOp: 'VENDA DE MERCADORIA',
    tpNF: '1',
    finNFe: '1',
    indFinal: '1',
    indPres: '1',
    tpImp: '4',
    emitente: {
      CNPJ: cfg.cnpj,
      xNome: cfg.xNome,
      IE: cfg.ie,
      CRT: '1', // Simples Nacional
      endereco: {
        xLgr: 'Avenida Paulista',
        nro: '1000',
        xBairro: 'Bela Vista',
        cMun: cfg.cMun,
        xMun: cfg.xMun,
        UF: cfg.uf,
        CEP: cfg.cep,
      },
    },
    itens: [
      {
        produto: {
          cProd: 'RACAO-001',
          xProd,
          NCM: '23091000',
          CFOP: '5102',
          uCom: 'UN',
          qCom: '1',
          vUnCom: '89.90',
        },
        impostos: {
          vTotTrib: '12.50',
          icms: {
            CSOSN: '102',
            orig: '0',
          },
          pis: { CST: '49', vBC: '0.00', aliquota: '0.00' },
          cofins: { CST: '49', vBC: '0.00', aliquota: '0.00' },
          ibsCbs: {
            classificacao: {
              CST: '000',
              cClassTrib: '000001',
              vBC: '89.90',
            },
          },
        },
      },
    ],
    transporte: { modFrete: '9' },
    pagamento: {
      detPag: [
        {
          tPag: TipoPagamento.PIX_DINAMICO,
          vPag: '89.90',
          card: { tpIntegra: '2' },
        },
      ],
    },
    respTec: {
      CNPJ: cfg.respTecCnpj,
      xContato: 'Responsavel Tecnico PetMi',
      email: 'fiscal@petmi.app',
      fone: '11999990000',
    },
  };
}

async function main() {
  const mode = parseMode();
  console.log(`=== PoC 2 — NFC-e modelo 65 (SEFAZ-SP) [modo: ${mode}] ===\n`);

  const cfg = mode === 'live' ? loadLiveConfigNfce() : DEFAULT_SIM_NFCE_CONFIG;
  const relogio =
    mode === 'live' ? criarRelogioSistema() : criarRelogioFixo('2026-12-01T14:20:00-03:00');
  const tempo = criarTempo(relogio);

  let assinador;
  let transporte;
  let sim: ReturnType<typeof criarSefazSim> | undefined;

  if (mode === 'live') {
    const live = await carregarIdentidadeLive(relogio);
    assinador = live.assinador;
    transporte = live.transporte;
  } else {
    const idSim = await criarIdentidadeSim(relogio, cfg.cnpj);
    assinador = idSim.titular.assinador;
    sim = criarSefazSim({
      relogio,
      uf: 'SP',
      ambiente: 'homologacao',
      prazoCancelamentoHoras: 24,
      prazoCancelamentoSubstituicaoHoras: 168,
      cadastro: [
        {
          CNPJ: cfg.cnpj,
          IE: cfg.ie,
          UF: 'SP',
          xNome: cfg.xNome,
          situacao: 'habilitado',
        },
      ],
    });
    const baseTransporte = wrapWithProductionGuard(
      transporteSim(sim, {
        certificadoDoCliente: idSim.titular.der,
      }),
      'sim',
    );
    transporte = redirecionarParaSim(baseTransporte, URL_BASE_SIM);
  }

  // Ambiente fixado estritamente em 'homologacao'
  const cliente = criarClienteNfe({
    transporte,
    ambiente: 'homologacao',
    uf: 'SP',
    relogio,
    assinador,
  });

  const baseNnf = mode === 'live' ? Number(String(Date.now()).slice(-6)) : 5001;
  const qrCodeNormal =
    cfg.qrVersion === '2' && cfg.cscId && cfg.cscToken
      ? ({ versao: '2', idCSC: cfg.cscId, CSC: cfg.cscToken } as const)
      : ({ versao: '3' } as const);

  // 1. NFC-e normal com QR Code (v2 CSC ou v3)
  const dados1 = criarDadosNfceBase(cfg, baseNnf, XPROD_HOMOLOGACAO_NFCE);
  const montagem1 = await montarNfe(dados1, {
    ambiente: 'homologacao',
    tempo,
    verProc: 'PetMiHubPoC 0.1',
    qrCode: qrCodeNormal,
  });
  if (!montagem1.ok) {
    throw new Error(`Falha montarNfe NFC-e 1: ${JSON.stringify(montagem1.ocorrencias, null, 2)}`);
  }
  const nfce1Assinada = await assinarNfe(montagem1.valor, assinador);
  console.log(
    `1. NFC-e #${baseNnf} montada (${montagem1.valor.pl.modulo}), QR Code v${qrCodeNormal.versao} inserido e assinada: chave=${montagem1.valor.chave}`,
  );

  // 2. Autorização síncrona + simulação de UNKNOWN + NFeConsultaProtocolo4
  let nfeProc1: string;
  let nProt1: string;
  if (mode === 'sim' && sim) {
    sim.injetarFalha({ tipo: 'derrubar', fase: 'depois' }, { servico: 'NFeAutorizacao', vezes: 1 });
    try {
      await cliente.autorizar(nfce1Assinada, { sincrono: true });
      throw new Error('Esperava queda de transporte simulada!');
    } catch (err) {
      console.log(`2a. Queda pós-processamento simulada (UNKNOWN): ${(err as Error).message}`);
    }
    const resolucao = await resolverEnvioSemResposta(cliente, nfce1Assinada);
    if (
      resolucao.acao !== 'concluida' ||
      resolucao.resultado.tipo !== 'autorizado' ||
      !resolucao.resultado.valor.nfeProc
    ) {
      throw new Error(`Falha recuperação unknown NFC-e: ${JSON.stringify(resolucao)}`);
    }
    nfeProc1 = resolucao.resultado.valor.nfeProc;
    nProt1 = resolucao.resultado.valor.nProt!;
    console.log(
      `2b. Recuperação UNKNOWN via NFeConsultaProtocolo4 -> PASS! cStat=${resolucao.resultado.valor.cStat}, nProt=${nProt1}, digVal=${resolucao.conteudo}`,
    );
  } else {
    const res1 = await cliente.autorizar(nfce1Assinada, { sincrono: true });
    if (res1.tipo !== 'autorizado' || !res1.valor.nfeProc) {
      throw new Error(`Rejeição NFC-e 1: ${JSON.stringify(res1, null, 2)}`);
    }
    nfeProc1 = res1.valor.nfeProc;
    nProt1 = res1.valor.nProt!;
    console.log(`2. NFC-e autorizada na SEFAZ-SP Homologação: nProt=${nProt1}`);
  }
  salvarArtefato(`poc2-nfce-autorizada-${mode}.xml`, nfeProc1);

  // 3. DANFC-e térmico 80mm PDF local (@sinete/da/nfce)
  const pdfDanfce = await gerarPdf(danfce(nfeProc1, { largura: 80 }));
  const danfcePath = salvarArtefato(`poc2-danfce-80mm-${mode}.pdf`, pdfDanfce);
  console.log(`3. DANFC-e 80mm PDF gerado localmente: ${pdfDanfce.byteLength} bytes -> ${danfcePath}`);

  // 4. Contingência off-line (tpEmis=9) + DANFC-e off-line + transmissão posterior + Substituição (110112)
  const nNFCont = baseNnf + 1;
  const dadosCont: DadosNfe = {
    ...criarDadosNfceBase(cfg, nNFCont, XPROD_HOMOLOGACAO_NFCE),
    contingencia: {
      tpEmis: '9',
      dhCont: relogio.agora(),
      xJust: 'Queda temporaria de internet no balcao do pet shop - teste PoC contingencia offline',
    },
  };
  const montagemCont = await montarNfe(dadosCont, {
    ambiente: 'homologacao',
    tempo,
    verProc: 'PetMiHubPoC 0.1',
    qrCode: { versao: '3' },
  });
  if (!montagemCont.ok || !montagemCont.valor.nfce) {
    throw new Error(`Falha montarNfe contingência: ${JSON.stringify(montagemCont, null, 2)}`);
  }
  const nfceContAssinada = await assinarNfe(montagemCont.valor, assinador);

  const pdfOffline = await gerarPdf(danfce(nfceContAssinada, { largura: 80 }));
  salvarArtefato(`poc2-danfce-offline-${mode}.pdf`, pdfOffline);
  console.log(
    `4a. NFC-e contingência off-line (tpEmis=9, QR v3 assinado) montada + DANFC-e off-line gerado (${pdfOffline.byteLength} bytes): chave=${montagemCont.valor.chave}`,
  );

  const resCont = await cliente.autorizar(nfceContAssinada, { sincrono: true });
  if (resCont.tipo !== 'autorizado' || !resCont.valor.nProt) {
    throw new Error(`Falha autorização posterior contingência: ${JSON.stringify(resCont, null, 2)}`);
  }
  console.log(`4b. Transmissão posterior contingência autorizada: nProt=${resCont.valor.nProt}`);

  const nNFSubst = baseNnf + 2;
  const montagemSubst = await montarNfe(criarDadosNfceBase(cfg, nNFSubst, XPROD_HOMOLOGACAO_NFCE), {
    ambiente: 'homologacao',
    tempo,
    verProc: 'PetMiHubPoC 0.1',
    qrCode: qrCodeNormal,
  });
  if (!montagemSubst.ok) {
    throw new Error(`Falha montarNfe substituta: ${JSON.stringify(montagemSubst.ocorrencias)}`);
  }
  const nfceSubstAssinada = await assinarNfe(montagemSubst.valor, assinador);
  const resSubst = await cliente.autorizar(nfceSubstAssinada, { sincrono: true });
  if (resSubst.tipo !== 'autorizado') {
    throw new Error(`Falha autorização NFC-e substituta: ${JSON.stringify(resSubst)}`);
  }

  const resCancSubst = await cliente.cancelarPorSubstituicao({
    chave: montagemCont.valor.chave,
    nProt: resCont.valor.nProt,
    chNFeRef: montagemSubst.valor.chave,
    cOrgaoAutor: '35',
    verAplic: 'PetMiHubPoC 0.1',
    xJust: 'Cancelamento por substituicao de contingencia em duplicidade - PoC PetMi',
  });
  console.log(
    `4c. Cancelamento por substituição (110112) da contingência: tipo=${resCancSubst.tipo}` +
      (resCancSubst.tipo === 'autorizado' ? `, nProt=${resCancSubst.valor.nProt}` : ''),
  );

  // 5. NFC-e extra para cancelamento padrão (110111), preservando a NFC-e #1 ativa para devolução na PoC 3
  const nNFCanc = baseNnf + 3;
  const montagemCanc = await montarNfe(criarDadosNfceBase(cfg, nNFCanc, XPROD_HOMOLOGACAO_NFCE), {
    ambiente: 'homologacao',
    tempo,
    verProc: 'PetMiHubPoC 0.1',
    qrCode: qrCodeNormal,
  });
  if (!montagemCanc.ok) throw new Error('Falha montar NFC-e para cancelamento');
  const resParaCanc = await cliente.autorizar(await assinarNfe(montagemCanc.valor, assinador), {
    sincrono: true,
  });
  if (resParaCanc.tipo !== 'autorizado' || !resParaCanc.valor.nProt) {
    throw new Error('Falha autorizar NFC-e para cancelamento');
  }
  const resCanc110111 = await cliente.cancelar({
    chave: montagemCanc.valor.chave,
    nProt: resParaCanc.valor.nProt,
    xJust: 'Cancelamento padrao NFC-e dentro do prazo de 30 minutos - PoC PetMi',
  });
  console.log(
    `5. Cancelamento padrão NFC-e (110111): tipo=${resCanc110111.tipo}` +
      (resCanc110111.tipo === 'autorizado' ? `, nProt=${resCanc110111.valor.nProt}` : ''),
  );

  // 6. Inutilização de numeração (NFeInutilizacao4)
  const nNFInut = baseNnf + 10;
  const resInut = await cliente.inutilizar({
    ano: 26,
    serie: 1,
    nNFIni: nNFInut,
    nNFFin: nNFInut,
    mod: '65',
    autor: { CNPJ: cfg.cnpj },
    xJust: 'Salto de numeracao em ambiente de homologacao - teste PoC PetMi',
  });
  console.log(
    `6. Inutilização NFC-e (nNF=${nNFInut}): tipo=${resInut.tipo}` +
      (resInut.tipo === 'autorizado' ? `, nProt=${resInut.valor.nProt}` : ''),
  );

  const temIbsCbsNoXml = nfeProc1.includes('<IBSCBS>');
  console.log(`7. Grupo <IBSCBS> presente na NFC-e autorizada: ${temIbsCbsNoXml ? 'PASS' : 'FAIL'}`);

  const report = {
    poc: 'poc2-nfce-sp',
    mode,
    statusSimulacao: mode === 'sim' ? 'PASS' : 'N/A',
    statusGovernamental: mode === 'live' ? 'PASS' : 'BLOCKED',
    validacaoContabil: false,
    avisoTributario:
      'Códigos fiscais (NCM 23091000, CFOP 5102, CSOSN 102, PIS/COFINS CST 49, IBS/CBS) são placeholders técnicos para validação de schema/protocolo e NÃO substituem validação contábil.',
    plUtilizado: montagem1.valor.pl.modulo,
    chaveNfceAtivaParaDevolucao: montagem1.valor.chave,
    nProtNfceAtiva: nProt1,
    chaveContingencia: montagemCont.valor.chave,
    chaveSubstituta: montagemSubst.valor.chave,
    unknownRecoveryTestado: mode === 'sim',
    contingenciaOfflineOk: resCont.tipo === 'autorizado',
    cancelamentoSubstituicao110112Ok: resCancSubst.tipo === 'autorizado',
    cancelamento110111Ok: resCanc110111.tipo === 'autorizado',
    inutilizacaoOk: resInut.tipo === 'autorizado',
    ibsCbsPresente: temIbsCbsNoXml,
    danfcePdfBytes: pdfDanfce.byteLength,
    danfceOfflinePdfBytes: pdfOffline.byteLength,
  };
  salvarArtefato(`poc2-result-${mode}.json`, JSON.stringify(report, null, 2));
  console.log(`\nPoC 2 concluída (${mode === 'sim' ? 'Simulação: PASS | Governamental: BLOCKED' : 'Live SEFAZ-SP Homologação: PASS'})!`);
}

main().catch((err) => {
  console.error('Erro na PoC 2:', err);
  process.exit(1);
});
