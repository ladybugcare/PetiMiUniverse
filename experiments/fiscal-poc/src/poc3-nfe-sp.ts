import fs from 'node:fs';
import path from 'node:path';
import {
  assinarNfe,
  criarClienteNfe,
  montarNfe,
  resolverEnvioSemResposta,
  TipoPagamento,
  XNOME_HOMOLOGACAO,
  type DadosNfe,
} from 'sinete/nfe';
import { danfe, gerarPdf } from 'sinete/da/nfe';
import { daEvento } from 'sinete/da/evento';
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
  DEFAULT_SIM_NFE_CONFIG,
  loadLiveConfigNfe,
  OUT_DIR,
  parseMode,
  salvarArtefato,
  type PocNfeSpConfig,
} from './env.js';
import { wrapWithProductionGuard } from './guards.js';

function lerChaveNfcePoc2(mode: 'sim' | 'live', cfg: PocNfeSpConfig): string {
  if (cfg.chaveNfceRefOpcional) return cfg.chaveNfceRefOpcional;
  const file = path.join(OUT_DIR, `poc2-result-${mode}.json`);
  if (fs.existsSync(file)) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.chaveNfceAtivaParaDevolucao) {
      return data.chaveNfceAtivaParaDevolucao;
    }
  }
  if (mode === 'live') {
    throw new Error(
      'Modo --live da PoC 3 exige uma chave de NFC-e autorizada em homologação da PoC 2 (execute poc:2:nfce:live antes ou informe POC_NFCE_REF_CHAVE).',
    );
  }
  return '35261211222333000181650010000050011000050013';
}

function criarDadosNfeNormal(cfg: PocNfeSpConfig, nNF: number): DadosNfe {
  // PLACEHOLDERS TÉCNICOS DE SIMULAÇÃO (NÃO equivale a validação contábil)
  return {
    modelo: '55',
    serie: 1,
    nNF,
    natOp: 'VENDA DE MERCADORIA',
    tpNF: '1',
    finNFe: '1',
    indFinal: '1',
    indPres: '1',
    tpImp: '1',
    emitente: {
      CNPJ: cfg.cnpj,
      xNome: cfg.xNome,
      IE: cfg.ie,
      CRT: '1',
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
    destinatario: {
      CPF: '11144477735',
      xNome: XNOME_HOMOLOGACAO,
      indIEDest: '9',
      endereco: {
        xLgr: 'Rua Augusta',
        nro: '500',
        xBairro: 'Consolacao',
        cMun: cfg.cMun,
        xMun: cfg.xMun,
        UF: cfg.uf,
        CEP: '01305000',
      },
    },
    itens: [
      {
        produto: {
          cProd: 'RACAO-001',
          xProd: 'Racao Premium Caes Adultos 15kg',
          NCM: '23091000',
          CFOP: '5102',
          uCom: 'UN',
          qCom: '2',
          vUnCom: '180.00',
        },
        impostos: {
          vTotTrib: '45.00',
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
              vBC: '360.00',
            },
          },
        },
      },
    ],
    transporte: { modFrete: '9' },
    pagamento: {
      detPag: [
        {
          tPag: TipoPagamento.CARTAO_CREDITO,
          vPag: '360.00',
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

function criarDadosNfeDevolucao(
  cfg: PocNfeSpConfig,
  nNF: number,
  chaveNfceOriginal: string,
): DadosNfe {
  // PLACEHOLDER TÉCNICO para devolução finNFe=4 — NÃO validado contabilmente:
  // Validar com contador: CFOP 1202 (sem ST) vs 1411 (com ST), CSOSN 900 vs 102/500,
  // uso de indPres=1 vs 0 e obrigatoriedade de grupo IBS/CBS na devolução a partir de 2027.
  return {
    modelo: '55',
    serie: 1,
    nNF,
    natOp: 'DEVOLUCAO DE VENDA DE MERCADORIA',
    tpNF: '0',
    finNFe: '4',
    indFinal: '1',
    indPres: '1',
    tpImp: '1',
    referenciadas: [{ refNFe: chaveNfceOriginal }],
    emitente: {
      CNPJ: cfg.cnpj,
      xNome: cfg.xNome,
      IE: cfg.ie,
      CRT: '1',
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
    destinatario: {
      CPF: '11144477735',
      xNome: XNOME_HOMOLOGACAO,
      indIEDest: '9',
      endereco: {
        xLgr: 'Rua Augusta',
        nro: '500',
        xBairro: 'Consolacao',
        cMun: cfg.cMun,
        xMun: cfg.xMun,
        UF: cfg.uf,
        CEP: '01305000',
      },
    },
    itens: [
      {
        produto: {
          cProd: 'RACAO-001',
          xProd: 'Racao Premium Caes Adultos - Devolucao',
          NCM: '23091000',
          CFOP: '1202',
          uCom: 'UN',
          qCom: '1',
          vUnCom: '89.90',
        },
        impostos: {
          icms: {
            CSOSN: '900',
            orig: '0',
          },
          pis: { CST: '49', vBC: '0.00', aliquota: '0.00' },
          cofins: { CST: '49', vBC: '0.00', aliquota: '0.00' },
        },
      },
    ],
    transporte: { modFrete: '9' },
    pagamento: {
      detPag: [{ tPag: TipoPagamento.SEM_PAGAMENTO, vPag: '0.00' }],
    },
    informacoesAdicionais: {
      infCpl: `Devolucao referente a NFC-e chave ${chaveNfceOriginal}`,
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
  console.log(`=== PoC 3 — NF-e modelo 55 + Devolução finNFe=4 (SEFAZ-SP) [modo: ${mode}] ===\n`);

  const cfg = mode === 'live' ? loadLiveConfigNfe() : DEFAULT_SIM_NFE_CONFIG;
  const relogio =
    mode === 'live' ? criarRelogioSistema() : criarRelogioFixo('2026-12-01T14:30:00-03:00');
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

  const baseNnf = mode === 'live' ? Number(String(Date.now()).slice(-6)) : 7001;

  // 1. NF-e modelo 55 normal + simulação de UNKNOWN + recuperação NFeConsultaProtocolo4
  const montagem1 = await montarNfe(criarDadosNfeNormal(cfg, baseNnf), {
    ambiente: 'homologacao',
    tempo,
    verProc: 'PetMiHubPoC 0.1',
  });
  if (!montagem1.ok) {
    throw new Error(`Falha montarNfe 55 normal: ${JSON.stringify(montagem1.ocorrencias, null, 2)}`);
  }
  const nfe1Assinada = await assinarNfe(montagem1.valor, assinador);

  let nfeProc1: string;
  let nProt1: string;
  if (mode === 'sim' && sim) {
    sim.injetarFalha({ tipo: 'derrubar', fase: 'depois' }, { servico: 'NFeAutorizacao', vezes: 1 });
    try {
      await cliente.autorizar(nfe1Assinada, { sincrono: true });
      throw new Error('Esperava erro de transporte simulado!');
    } catch (err) {
      console.log(`1a. Queda pós-processamento simulada (UNKNOWN): ${(err as Error).message}`);
    }
    const resolucao = await resolverEnvioSemResposta(cliente, nfe1Assinada);
    if (
      resolucao.acao !== 'concluida' ||
      resolucao.resultado.tipo !== 'autorizado' ||
      !resolucao.resultado.valor.nfeProc
    ) {
      throw new Error(`Falha recuperação unknown NF-e: ${JSON.stringify(resolucao)}`);
    }
    nfeProc1 = resolucao.resultado.valor.nfeProc;
    nProt1 = resolucao.resultado.valor.nProt!;
    console.log(
      `1b. Recuperação UNKNOWN via NFeConsultaProtocolo4 -> PASS! chave=${montagem1.valor.chave}, nProt=${nProt1}`,
    );
  } else {
    const res1 = await cliente.autorizar(nfe1Assinada, { sincrono: true });
    if (res1.tipo !== 'autorizado' || !res1.valor.nfeProc) {
      throw new Error(`Rejeição NF-e 55: ${JSON.stringify(res1, null, 2)}`);
    }
    nfeProc1 = res1.valor.nfeProc;
    nProt1 = res1.valor.nProt!;
    console.log(
      `1. NF-e 55 autorizada na SEFAZ-SP: chave=${montagem1.valor.chave}, nProt=${nProt1}`,
    );
  }
  salvarArtefato(`poc3-nfe55-normal-${mode}.xml`, nfeProc1);

  // 2. DANFE A4 PDF local (@sinete/da/nfe)
  const pdfDanfe = await gerarPdf(danfe(nfeProc1, { formato: 'retrato' }));
  const danfePath = salvarArtefato(`poc3-danfe-a4-${mode}.pdf`, pdfDanfe);
  console.log(`2. DANFE A4 PDF gerado localmente: ${pdfDanfe.byteLength} bytes -> ${danfePath}`);

  // 3. Carta de Correção Eletrônica (110110) + DACCe PDF
  const resCce = await cliente.cartaCorrecao({
    chave: montagem1.valor.chave,
    nSeqEvento: 1,
    xCorrecao: 'Correcao de informacoes complementares do pedido - PoC PetMi Hub',
  });
  if (resCce.tipo !== 'autorizado') {
    throw new Error(`Falha CC-e 110110: ${JSON.stringify(resCce, null, 2)}`);
  }
  const pdfDacce = await gerarPdf(daEvento(resCce.valor.procEventoNFe, { nfe: nfeProc1 }));
  salvarArtefato(`poc3-dacce-${mode}.pdf`, pdfDacce);
  console.log(`3. CC-e (110110) registrada + DACCe PDF gerado: ${pdfDacce.byteLength} bytes`);

  // 4. Cancelamento NF-e (110111)
  const resCanc = await cliente.cancelar({
    chave: montagem1.valor.chave,
    nProt: nProt1,
    xJust: 'Cancelamento de teste NF-e 55 em homologacao dentro do prazo de 24h',
  });
  if (resCanc.tipo !== 'autorizado') {
    throw new Error(`Falha cancelamento NF-e 110111: ${JSON.stringify(resCanc, null, 2)}`);
  }
  console.log(`4. Cancelamento NF-e (110111): tipo=autorizado, nProt=${resCanc.valor.nProt}`);

  // 5. NF-e de DEVOLUÇÃO (finNFe=4, tpNF=0, CFOP 1202) referenciando a NFC-e da PoC 2
  const chaveNfceRef = lerChaveNfcePoc2(mode, cfg);
  const montagemDevol = await montarNfe(criarDadosNfeDevolucao(cfg, baseNnf + 1, chaveNfceRef), {
    ambiente: 'homologacao',
    tempo,
    verProc: 'PetMiHubPoC 0.1',
  });
  if (!montagemDevol.ok) {
    throw new Error(
      `Falha montarNfe devolução finNFe=4: ${JSON.stringify(montagemDevol.ocorrencias, null, 2)}`,
    );
  }
  const devolAssinada = await assinarNfe(montagemDevol.valor, assinador);
  const resDevol = await cliente.autorizar(devolAssinada, { sincrono: true });
  if (resDevol.tipo !== 'autorizado' || !resDevol.valor.nfeProc) {
    throw new Error(`Rejeição NF-e devolução finNFe=4: ${JSON.stringify(resDevol, null, 2)}`);
  }
  salvarArtefato(`poc3-nfe55-devolucao-${mode}.xml`, resDevol.valor.nfeProc);
  const pdfDanfeDevol = await gerarPdf(danfe(resDevol.valor.nfeProc, { formato: 'retrato' }));
  salvarArtefato(`poc3-danfe-devolucao-${mode}.pdf`, pdfDanfeDevol);
  console.log(
    `5. NF-e Devolução (finNFe=4) referenciando NFC-e (${chaveNfceRef}) autorizada! ` +
      `chave=${montagemDevol.valor.chave}, nProt=${resDevol.valor.nProt}, DANFE=${pdfDanfeDevol.byteLength} bytes`,
  );

  // 6. Inutilização de numeração NF-e 55
  const nNFInut = baseNnf + 10;
  const resInut = await cliente.inutilizar({
    ano: 26,
    serie: 1,
    nNFIni: nNFInut,
    nNFFin: nNFInut,
    mod: '55',
    autor: { CNPJ: cfg.cnpj },
    xJust: 'Salto de numeracao NF-e 55 em ambiente de homologacao - teste PoC PetMi',
  });
  console.log(
    `6. Inutilização NF-e 55 (nNF=${nNFInut}): tipo=${resInut.tipo}` +
      (resInut.tipo === 'autorizado' ? `, nProt=${resInut.valor.nProt}` : ''),
  );

  const temIbsCbsNoXml = nfeProc1.includes('<IBSCBS>');
  const temRefNfeNaDevol = resDevol.valor.nfeProc.includes(`<refNFe>${chaveNfceRef}</refNFe>`);
  console.log(
    `7. Validações finais: <IBSCBS>=${temIbsCbsNoXml ? 'PASS' : 'FAIL'}, <refNFe>=${temRefNfeNaDevol ? 'PASS' : 'FAIL'}`,
  );

  const report = {
    poc: 'poc3-nfe-sp',
    mode,
    statusSimulacao: mode === 'sim' ? 'PASS' : 'N/A',
    statusGovernamental: mode === 'live' ? 'PASS' : 'BLOCKED',
    validacaoContabil: false,
    avisoTributario:
      'Códigos fiscais (CFOP 5102/1202, NCM 23091000, CSOSN 102/900, PIS/COFINS CST 49, IBS/CBS) são placeholders técnicos para validação de schema/protocolo e NÃO substituem validação contábil.',
    plUtilizado: montagem1.valor.pl.modulo,
    chaveNfeNormal: montagem1.valor.chave,
    chaveNfeDevolucao: montagemDevol.valor.chave,
    chaveNfceReferenciada: chaveNfceRef,
    refNfeConfirmadaNoXml: temRefNfeNaDevol,
    unknownRecoveryTestado: mode === 'sim',
    cce110110Ok: resCce.tipo === 'autorizado',
    cancelamento110111Ok: resCanc.tipo === 'autorizado',
    devolucaoFinNFe4Ok: resDevol.tipo === 'autorizado',
    inutilizacaoOk: resInut.tipo === 'autorizado',
    ibsCbsPresente: temIbsCbsNoXml,
    danfeNormalPdfBytes: pdfDanfe.byteLength,
    danfeDevolucaoPdfBytes: pdfDanfeDevol.byteLength,
    daccePdfBytes: pdfDacce.byteLength,
  };
  salvarArtefato(`poc3-result-${mode}.json`, JSON.stringify(report, null, 2));
  console.log(`\nPoC 3 concluída (${mode === 'sim' ? 'Simulação: PASS | Governamental: BLOCKED' : 'Live SEFAZ-SP Homologação: PASS'})!`);
}

main().catch((err) => {
  console.error('Erro na PoC 3:', err);
  process.exit(1);
});
