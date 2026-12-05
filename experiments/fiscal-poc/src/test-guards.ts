import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import type { Transporte } from 'sinete/transport';
import {
  assertHomologationOnlyRequest,
  ErroBloqueioProducao,
  wrapWithProductionGuard,
} from './guards.js';

function criarTransporteSpy(): { transporte: Transporte; chamadas: number } {
  const state = { chamadas: 0 };
  const transporte: Transporte = {
    capacidades: {
      runtime: 'node',
      renegociacao: true,
      tls12Cbc: true,
      tls12Dhe: true,
      controleDeSigalgs: true,
      conferenciaDoCertificadoLocal: true,
    },
    async enviar() {
      state.chamadas += 1;
      return {
        status: 200,
        cabecalhos: {},
        corpo: new TextEncoder().encode('<ok/>'),
        texto: () => '<ok/>',
        duracaoMs: 1,
        tls: {
          protocolo: 'TLSv1.2',
          cifra: 'mock',
          retomada: false,
          certificadoLocalCarregado: true,
        },
      };
    },
    async fechar() {},
  };
  return {
    transporte,
    get chamadas() {
      return state.chamadas;
    },
  };
}

async function main() {
  console.log('=== Teste de Proteção Contra Produção (guards.ts) ===\n');

  // 1. Bloqueia TODOS os hosts de produção conhecidos no modo --live
  const prodUrls = [
    'https://sefin.nfse.gov.br/API/SefinNacional/nfse',
    'https://adn.nfse.gov.br/parametrizacao/3550308/convenio',
    'https://nfce.fazenda.sp.gov.br/ws/NFeAutorizacao4.asmx',
    'https://nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx',
    'https://qualquer-host-desconhecido.gov.br/ws',
  ];
  for (const url of prodUrls) {
    assert.throws(
      () => assertHomologationOnlyRequest(url, '<NFe><tpAmb>2</tpAmb></NFe>', 'live'),
      ErroBloqueioProducao,
      `Deveria bloquear host de produção/desconhecido: ${url}`,
    );
  }
  console.log(`1. Bloqueio de ${prodUrls.length} URLs de produção/fora da allowlist: PASS`);

  // 2. Bloqueia XML SOAP com <tpAmb>1</tpAmb> mesmo apontando para URL de homologação
  assert.throws(
    () =>
      assertHomologationOnlyRequest(
        'https://homologacao.nfce.fazenda.sp.gov.br/ws/NFeAutorizacao4.asmx',
        '<NFe><infNFe><ide><tpAmb>1</tpAmb></ide></infNFe></NFe>',
        'live',
      ),
    ErroBloqueioProducao,
    'Deveria bloquear XML SOAP com tpAmb=1',
  );
  console.log('2. Bloqueio de XML SOAP com <tpAmb>1</tpAmb> em URL de homologação: PASS');

  // 3. Bloqueia DPS JSON (GZip+Base64) com <tpAmb>1</tpAmb> mesmo apontando para Produção Restrita
  const dpsProdXml = '<?xml version="1.0" encoding="UTF-8"?><DPS><infDPS><tpAmb>1</tpAmb></infDPS></DPS>';
  const dpsProdJson = JSON.stringify({
    dpsXmlGZipB64: zlib.gzipSync(Buffer.from(dpsProdXml, 'utf8')).toString('base64'),
  });
  assert.throws(
    () =>
      assertHomologationOnlyRequest(
        'https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/nfse',
        dpsProdJson,
        'live',
      ),
    ErroBloqueioProducao,
    'Deveria bloquear DPS GZip+Base64 com tpAmb=1',
  );
  console.log('3. Bloqueio de DPS GZip+Base64 com <tpAmb>1</tpAmb> em Produção Restrita: PASS');

  // 4. Modo --sim bloqueia até mesmo hosts de homologação reais (nada sai do processo!)
  assert.throws(
    () =>
      assertHomologationOnlyRequest(
        'https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/nfse',
        undefined,
        'sim',
      ),
    ErroBloqueioProducao,
    'Modo --sim não pode acessar nenhum host externo',
  );
  console.log('4. Modo --sim bloqueia qualquer host fora de sefaz-sim.invalid: PASS');

  // 5. Wrapper de Transporte impede execução do transporte interno quando bloqueado, e permite homologação válida
  const spy = criarTransporteSpy();
  const guarded = wrapWithProductionGuard(spy.transporte, 'live');
  await assert.rejects(
    () =>
      guarded.enviar({
        metodo: 'POST',
        url: 'https://nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx',
        cabecalhos: {},
        corpo: '<NFe><tpAmb>2</tpAmb></NFe>',
      }),
    ErroBloqueioProducao,
  );
  assert.equal(spy.chamadas, 0, 'Nenhuma requisição deveria chegar ao transporte subjacente');

  const okResp = await guarded.enviar({
    metodo: 'POST',
    url: 'https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx',
    cabecalhos: {},
    corpo: '<NFe><tpAmb>2</tpAmb></NFe>',
  });
  assert.equal(okResp.status, 200);
  assert.equal(spy.chamadas, 1);
  console.log('5. Wrapper wrapWithProductionGuard (0 chamadas bloqueadas, 1 homologação válida permitida): PASS');

  console.log('\nTodos os testes de proteção contra produção PASSARAM!');
}

main().catch((err) => {
  console.error('Falha nos testes de proteção contra produção:', err);
  process.exit(1);
});
