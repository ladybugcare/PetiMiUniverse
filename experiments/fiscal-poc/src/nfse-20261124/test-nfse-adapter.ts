import assert from 'node:assert/strict';
import { ErroDeConfiguracao, ErroRespostaInvalida } from 'sinete/core';
import { assinarDps, criarClienteNfse, montarDps } from 'sinete/nfse';
import { criarNfseSim } from '@sinete/sefaz-sim';
import {
  criarIdentidadeSim,
  criarRelogioFixo,
  criarTempo,
  DEFAULT_SIM_NFSE_CONFIG,
} from '../env.js';
import { ErroBloqueioProducao, wrapWithProductionGuard } from '../guards.js';
import { nfseEndpoint } from 'sinete/transport';
import {
  consultarDpsContratoOficial,
  criarClienteNfseAdaptado,
  criarSimTransporteContratoReal,
  normalizarIdDpsConsulta,
  resolverEnvioSemRespostaAdaptado,
} from './nfse-adapter.js';

async function main() {
  console.log('=== Testes de Regressão — Adapter Isolado NFS-e & Contrato GET /dps/{id} (42 posições) ===\n');

  // 1. Normalização canônica 45 -> 42 posições (CNPJ numérico sintético, CPF com 000, CNPJ alfanumérico)
  const idSim45 = 'DPS351300921122233300018100001000000000946339';
  const idSim42 = '351300921122233300018100001000000000946339';
  const norm1 = normalizarIdDpsConsulta(idSim45);
  assert.equal(norm1.idDps45, idSim45);
  assert.equal(norm1.idConsulta42, idSim42);
  assert.equal(norm1.idConsulta42.length, 42);
  assert.equal(norm1.cLocEmi, '3513009');
  assert.equal(norm1.tpInsc, '2');
  assert.equal(norm1.inscricao14, '11222333000181');
  assert.equal(norm1.serie5, '00001');
  assert.equal(norm1.nDps15, '000000000946339');

  const norm1b = normalizarIdDpsConsulta(idSim42);
  assert.equal(norm1b.idDps45, idSim45);
  assert.equal(norm1b.idConsulta42, idSim42);

  // CPF (tpInsc=1): 14 posições preenchidas com 000 à esquerda
  const idCpf45 = 'DPS355030810001114447773500001000000000000042';
  const normCpf = normalizarIdDpsConsulta(idCpf45);
  assert.equal(normCpf.tpInsc, '1');
  assert.equal(normCpf.idConsulta42, '355030810001114447773500001000000000000042');
  assert.equal(normCpf.idConsulta42.length, 42);

  // CNPJ alfanumérico (NT 2026.004)
  const idAlfa45 = 'DPS3550308212AB34CD56EF8900001000000000000007';
  const normAlfa = normalizarIdDpsConsulta(idAlfa45);
  assert.equal(normAlfa.tpInsc, '2');
  assert.equal(normAlfa.idConsulta42, '3550308212AB34CD56EF8900001000000000000007');
  console.log('1. Normalização canônica 45 <-> 42 posições (CNPJ, CPF 000-padded, CNPJ alfanumérico): PASS');

  // 2. Rejeição de identificadores inválidos
  const invalidos = [
    '',
    'DPS123',
    'ABC351300921122233300018100001000000000946339',
    'DPS355030811111111111111100001000000000000001', // CPF sem 000 à esquerda
    'DPS351300921122233300018100001000000000000000', // nDPS zerado
    '35130092112223330001810000100000000094633', // 41 chars
    '3513009211222333000181000010000000009463399', // 43 chars
  ];
  for (const inv of invalidos) {
    assert.throws(
      () => normalizarIdDpsConsulta(inv),
      ErroDeConfiguracao,
      `Deveria rejeitar identificador inválido: ${inv}`,
    );
  }
  console.log(`2. Rejeição de ${invalidos.length} identificadores malformados: PASS`);

  // 3. Reprodução do bug upstream (@sinete/nfse@0.4.1 -> HTTP 400) vs correção no adapter (42 posições -> HTTP 200)
  const relogio = criarRelogioFixo('2026-12-01T14:10:00-03:00');
  const tempo = criarTempo(relogio);
  const cfg = DEFAULT_SIM_NFSE_CONFIG;
  const idSim = await criarIdentidadeSim(relogio, cfg.cnpj);

  const sim = criarNfseSim({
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
            codigo: cfg.cTribNac,
            descricao: 'Servico teste regressao',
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

  const urlsCapturadas: string[] = [];
  const transporte = criarSimTransporteContratoReal(sim, {
    certificadoDoCliente: idSim.titular.der,
    interceptor: async (ctx, next) => {
      urlsCapturadas.push(`${ctx.metodo} ${ctx.path}`);
      return next(ctx.request);
    },
  });

  const montagem = await montarDps(
    {
      serie: '1',
      nDPS: '9001',
      cLocEmi: cfg.cMun,
      prestador: {
        CNPJ: cfg.cnpj,
        IM: cfg.im,
        regTrib: { opSimpNac: '3', regApTribSN: '1', regEspTrib: '0' },
      },
      tomador: { CPF: '11144477735', xNome: 'Tomador Teste' },
      servico: { local: { cLocPrestacao: cfg.cMun }, cTribNac: cfg.cTribNac, xDescServ: 'Teste regressao DPS' },
      valores: { vServ: '10.00' },
      tributacao: { issqn: { tribISSQN: '1', tpRetISSQN: '1' }, totTrib: { pTotTribSN: '6.00' } },
    },
    { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubPoC 0.1' },
  );
  assert.equal(montagem.ok, true);
  const dpsAssinada = await assinarDps(montagem.valor, idSim.titular.assinador);
  const id45 = montagem.valor.id;
  const id42 = normalizarIdDpsConsulta(id45).idConsulta42;

  const clienteBruto = criarClienteNfse({
    transporte,
    ambiente: 'homologacao',
    relogio,
    assinador: idSim.titular.assinador,
  });
  const clienteAdaptado = criarClienteNfseAdaptado({
    transporte,
    ambiente: 'homologacao',
    relogio,
    assinador: idSim.titular.assinador,
  });

  // Emite uma nota válida para existir no servidor
  const em = await clienteAdaptado.autorizar(dpsAssinada);
  assert.equal(em.tipo, 'autorizado');
  const chaveEsperada = em.valor.chaveAcesso;

  // 3a. Prova de regressão: o cliente bruto da Sinete envia /dps/DPS... (45 chars) e recebe HTTP 400 (como na SEFIN real)
  urlsCapturadas.length = 0;
  await assert.rejects(
    () => clienteBruto.consultarDps(id45),
    (err: unknown) => err instanceof ErroRespostaInvalida && /HTTP 400/.test(err.message),
    'Cliente bruto sinete@0.8.0 deveria falhar com HTTP 400 contra contrato estrito de 42 posições',
  );
  assert.equal(urlsCapturadas[0], `GET /sefin/dps/${id45}`);
  console.log('3a. Reprodução do bug upstream (cliente bruto envia 45 chars com DPS -> HTTP 400): PASS');

  // 3b. Cliente adaptado envia exatamente /dps/{42-posicoes} (sem prefixo DPS) e recebe HTTP 200
  urlsCapturadas.length = 0;
  const achado = await clienteAdaptado.consultarDps(id45);
  assert.deepEqual(achado, { idDps: id45, chaveAcesso: chaveEsperada });
  assert.equal(urlsCapturadas[0], `GET /sefin/dps/${id42}`);
  assert.ok(!urlsCapturadas[0]!.includes('/dps/DPS'), 'URL não pode conter prefixo DPS');

  const achadoDireto = await consultarDpsContratoOficial(clienteAdaptado, id42);
  assert.equal(achadoDireto?.idConsulta, id42);
  assert.equal(achadoDireto?.chaveAcesso, chaveEsperada);
  console.log('3b. Adapter isolado envia 42 posições sem prefixo DPS -> HTTP 200 e mesma chave: PASS');

  // 3c. DPS inexistente -> HTTP 404 tratado como undefined (sem erro)
  const idInexistente42 = `${cfg.cMun}2${cfg.cnpj}00001000000000009999`;
  urlsCapturadas.length = 0;
  const naoAchado = await clienteAdaptado.consultarDps(`DPS${idInexistente42}`);
  assert.equal(naoAchado, undefined);
  assert.equal(urlsCapturadas[0], `GET /sefin/dps/${idInexistente42}`);
  console.log('3c. DPS inexistente via 42 posições -> HTTP 404 tratado como undefined: PASS');

  // 3d. resolverEnvioSemRespostaAdaptado recupera chave sem duplicidade usando /dps/{42-pos}
  urlsCapturadas.length = 0;
  const resUnknown = await resolverEnvioSemRespostaAdaptado(clienteAdaptado, dpsAssinada);
  assert.equal(resUnknown.acao, 'concluida');
  assert.equal(resUnknown.chaveAcesso, chaveEsperada);
  assert.equal(urlsCapturadas[0], `GET /sefin/dps/${id42}`);
  assert.equal(sim.inspecao.nfses().length, 1);
  console.log('3d. resolverEnvioSemRespostaAdaptado recupera nota via /dps/{42-pos} sem duplicidade: PASS');

  // 4. Garante que o guard de produção não é contornado pelo adapter
  const clienteProdGuard = criarClienteNfseAdaptado({
    transporte: wrapWithProductionGuard(transporte, 'live'),
    ambiente: 'homologacao',
    relogio,
    assinador: idSim.titular.assinador,
    endpoint: () => nfseEndpoint({ ambiente: 'producao', api: 'sefin' }),
  });
  await assert.rejects(
    () => clienteProdGuard.consultarDps(id45),
    ErroBloqueioProducao,
    'Adapter não pode contornar trava de produção (guards.ts)',
  );
  console.log('4. Trava de produção (guards.ts) preservada no adapter: PASS');

  console.log('\nTodos os testes de regressão do adapter NFS-e PASSARAM!');
}

main().catch((err) => {
  console.error('Falha nos testes de regressão do adapter NFS-e:', err);
  process.exit(1);
});
