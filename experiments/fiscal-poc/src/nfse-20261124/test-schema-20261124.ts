import assert from 'node:assert/strict';
import { conferirAssinatura } from 'sinete/core/xml';
import { montarDps, montarPedidoCancelamento } from 'sinete/nfse';
import { criarIdentidadeSim, criarRelogioFixo, criarTempo } from '../env.js';
import {
  assinarDps20261124,
  MODULO_SCHEMA_20261124,
  montarDps20261124,
  validarNoSchema20261124,
  type DadosDps20261124,
} from './build-dps-20261124.js';
import { DPSElement, pedRegEventoElement } from './schema-1.01-20261124.js';

async function main() {
  console.log('=== Teste do Schema Oficial NFS-e Produção Restrita 24/11/2026 (1.01-20261124) ===\n');

  const relogio = criarRelogioFixo('2026-12-01T14:10:00-03:00');
  const tempo = criarTempo(relogio);
  const cnpj = '11222333000181';
  const idSim = await criarIdentidadeSim(relogio, cnpj);
  const assinador = idSim.titular.assinador;

  const baseEntrada: DadosDps20261124 = {
    serie: '1',
    nDPS: '2001',
    cLocEmi: '3550308',
    finNFSe: '0',
    indDest: '0',
    prestador: {
      CNPJ: cnpj,
      IM: '12345678',
      regTrib: {
        opSimpNac: '3',
        regApTribSN: '1',
        regEspTrib: '0',
      },
    },
    tomador: {
      CPF: '11144477735',
      xNome: 'Tomador Teste Producao Restrita',
    },
    servico: {
      local: { cLocPrestacao: '3550308' },
      cTribNac: '010501',
      xDescServ: 'Teste de licenciamento de software - validacao schema 20261124',
    },
    valores: { vServ: '10.00' },
    tributacao: {
      issqn: { tribISSQN: '1', tpRetISSQN: '1' },
      totTrib: { pTotTribSN: '6.00' },
    },
  };

  // 1. DPS sem <IBSCBS>, com finNFSe=0 e indDest=0 em <infDPS> + assinatura + verificação criptográfica
  const r1 = await montarDps20261124(baseEntrada, {
    ambiente: 'homologacao',
    tempo,
    verAplic: 'PetMiHubPoC 0.1',
  });
  assert.equal(r1.ok, true, `Esperava montagem 20261124 sem IBSCBS OK: ${JSON.stringify(r1)}`);
  assert.equal(r1.valor.modulo, MODULO_SCHEMA_20261124);
  assert.match(r1.valor.xml, /<finNFSe>0<\/finNFSe>/);
  assert.match(r1.valor.xml, /<toma>[\s\S]*?<\/toma><indDest>0<\/indDest><serv>/);
  const assinada1 = await assinarDps20261124(r1.valor, assinador);
  const verif1 = await conferirAssinatura(assinada1, { id: r1.valor.id, elemento: 'infDPS' });
  assert.equal(verif1.ok, true, `Assinatura XMLDSig da DPS 20261124 deveria verificar: ${verif1.ok ? '' : verif1.motivo}`);
  // Confirma que o XML já assinado também passa no XSD 20261124
  assert.deepEqual(validarNoSchema20261124(DPSElement, assinada1), []);
  console.log('1. DPS 20261124 (sem IBSCBS) montada, validada no XSD estrito, assinada e verificada: PASS');

  // 2. DPS com <IBSCBS> (finNFSe/indDest em <infDPS>, não duplicados em <IBSCBS>)
  const r2 = await montarDps20261124(
    {
      ...baseEntrada,
      nDPS: '2002',
      ibsCbs: {
        indFinal: '1',
        cIndOp: '100301',
        classificacao: { CST: '000', cClassTrib: '000001' },
      },
    },
    { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubPoC 0.1' },
  );
  assert.equal(r2.ok, true, `Esperava montagem 20261124 com IBSCBS OK: ${JSON.stringify(r2)}`);
  assert.match(r2.valor.xml, /<IBSCBS><indFinal>1<\/indFinal><cIndOp>100301<\/cIndOp>/);
  assert.match(r2.valor.xml, /<trib><CST>000<\/CST><cClassTrib>000001<\/cClassTrib><\/trib>/);
  assert.doesNotMatch(r2.valor.xml, /<IBSCBS>[\s\S]*<indDest>/);
  assert.doesNotMatch(r2.valor.xml, /<IBSCBS>[\s\S]*<finNFSe>/);
  const assinada2 = await assinarDps20261124(r2.valor, assinador);
  const verif2 = await conferirAssinatura(assinada2, { id: r2.valor.id, elemento: 'infDPS' });
  assert.equal(verif2.ok, true);
  console.log('2. DPS 20261124 (com IBSCBS) montada, validada no XSD estrito, assinada e verificada: PASS');

  // 3. DPS com indDest='1' e <dest> preenchido em <infDPS>
  const r3 = await montarDps20261124(
    {
      ...baseEntrada,
      nDPS: '2003',
      indDest: '1',
      destinatario: {
        CPF: '11144477735',
        xNome: 'Destinatario Teste',
      },
    },
    { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubPoC 0.1' },
  );
  assert.equal(r3.ok, true, `Esperava montagem 20261124 com <dest> OK: ${JSON.stringify(r3)}`);
  assert.match(r3.valor.xml, /<indDest>1<\/indDest><dest>[\s\S]*?<\/dest><serv>/);
  console.log('3. DPS 20261124 com indDest=1 e <dest> em <infDPS> validada no XSD estrito: PASS');

  // 3b. pTotTribSN digitado com uma casa ("6.0") é normalizado para TSDec2V2 ("6.00")
  const rDecimal = await montarDps20261124(
    {
      ...baseEntrada,
      nDPS: '2006',
      tributacao: {
        issqn: { tribISSQN: '1', tpRetISSQN: '1', pAliq: '2.5' },
        totTrib: { pTotTribSN: '6.0' },
      },
    },
    { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubPoC 0.1' },
  );
  assert.equal(rDecimal.ok, true, `Esperava normalizar 6.0 e 2.5: ${JSON.stringify(rDecimal)}`);
  assert.match(rDecimal.valor.xml, /<pTotTribSN>6\.00<\/pTotTribSN>/);
  assert.match(rDecimal.valor.xml, /<pAliq>2\.50<\/pAliq>/);
  console.log('3b. pTotTribSN "6.0" e pAliq "2.5" normalizados para duas casas no XSD 20261124: PASS');

  // 4. DPS de substituição (<subst>) no schema 20261124
  const chaveFake = '35503082211222333000181000000000000126120000000001';
  const r4 = await montarDps20261124(
    {
      ...baseEntrada,
      nDPS: '2004',
      substituicao: {
        chSubstda: chaveFake,
        cMotivo: '05',
        xMotivo: 'Substituicao de teste em Producao Restrita',
      },
    },
    { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubPoC 0.1' },
  );
  assert.equal(r4.ok, true, `Esperava montagem 20261124 com <subst> OK: ${JSON.stringify(r4)}`);
  assert.match(r4.valor.xml, /<subst><chSubstda>/);
  console.log('4. DPS 20261124 de substituição (<subst>) validada no XSD estrito: PASS');

  // 5. PROVA DE QUE A VALIDAÇÃO XSD ESTÁ ATIVA: DPS gerada pelo schema antigo (20260727) DEVE FALHAR no 20261124
  const rAntiga = await montarDps(
    {
      serie: '1',
      nDPS: '2005',
      cLocEmi: '3550308',
      prestador: {
        CNPJ: cnpj,
        IM: '12345678',
        regTrib: { opSimpNac: '3', regApTribSN: '1', regEspTrib: '0' },
      },
      tomador: { CPF: '11144477735', xNome: 'Tomador Teste Producao Restrita' },
      servico: {
        local: { cLocPrestacao: '3550308' },
        cTribNac: '010501',
        xDescServ: 'Teste de licenciamento de software - validacao schema antigo',
      },
      valores: { vServ: '10.00' },
      tributacao: {
        issqn: { tribISSQN: '1', tpRetISSQN: '1' },
        totTrib: { pTotTribSN: '6.00' },
      },
      ibsCbs: {
        finNFSe: '0',
        indFinal: '1',
        cIndOp: '100301',
        indDest: '0',
        classificacao: { CST: '000', cClassTrib: '000001' },
      },
    },
    { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubPoC 0.1' },
  );
  assert.equal(rAntiga.ok, true);
  const errosNoNovo = validarNoSchema20261124(DPSElement, rAntiga.valor.xml);
  assert.ok(
    errosNoNovo.length > 0,
    'DPS no leiaute antigo (20260727) deveria ser rejeitada pelo validador estrito 20261124!',
  );
  console.log(
    `5. Validação estrita comprovada: DPS antiga (20260727) rejeitada pelo XSD 20261124 com ${errosNoNovo.length} ocorrência(s): PASS`,
  );

  // 6. Trava contra produção no builder 20261124
  await assert.rejects(
    () => montarDps20261124(baseEntrada, { ambiente: 'producao', tempo, verAplic: 'PetMiHubPoC 0.1' }),
    /homologacao/i,
  );
  console.log('6. Bloqueio de ambiente=producao no montarDps20261124: PASS');

  // 7. Pedido de cancelamento (e101101) gerado pela sinete continua válido no pedRegEventoElement 20261124
  const rCanc = montarPedidoCancelamento(
    {
      chave: chaveFake,
      autor: { CNPJ: cnpj },
      cMotivo: '1',
      xMotivo: 'Cancelamento de teste para validacao do schema 20261124',
    },
    { ambiente: 'homologacao', relogio, verAplic: 'PetMiHubPoC 0.1' },
  );
  assert.equal(rCanc.ok, true);
  assert.deepEqual(validarNoSchema20261124(pedRegEventoElement, rCanc.valor.xml), []);
  console.log('7. Pedido de cancelamento e101101 compatível com pedRegEventoElement 20261124: PASS');

  console.log('\nTodos os testes do schema oficial 1.01-20261124 PASSARAM!');
}

main().catch((err) => {
  console.error('Falha nos testes do schema 20261124:', err);
  process.exit(1);
});
