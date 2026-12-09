import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DadosDps20261124 } from './buildDps20261124.js';
import { issueNfseHomologationSim, type NfseHomologSimIssueInput } from './homologationSimIssue.js';

const DPS_ME_EPP: DadosDps20261124 = {
  serie: '1',
  nDPS: '1001',
  cLocEmi: '3550308',
  finNFSe: '0',
  indDest: '0',
  prestador: {
    CNPJ: '11222333000181',
    IM: '12345678',
    regTrib: { opSimpNac: '3', regApTribSN: '1', regEspTrib: '0' },
  },
  tomador: { CPF: '11144477735', xNome: 'Tomador Teste Homologacao' },
  servico: {
    local: { cLocPrestacao: '3550308' },
    cTribNac: '050801',
    xDescServ: 'Banho e tosa higienica',
  },
  valores: { vServ: '120.00' },
  tributacao: {
    issqn: { tribISSQN: '1', tpRetISSQN: '1' },
    totTrib: { pTotTribSN: '4.50' },
  },
};

function input(dps: DadosDps20261124): NfseHomologSimIssueInput {
  return {
    dps,
    prestadorNome: 'PETMI CLINICA E PET SHOP LTDA',
    municipioNome: 'Sao Paulo',
    endereco: { xLgr: 'Rua Teste', nro: '10', xBairro: 'Centro', UF: 'SP', CEP: '01310100' },
    clockIso: '2026-12-01T14:10:00-03:00',
  };
}

describe('issueNfseHomologationSim', () => {
  it('emite no simulador a DPS resolvida, sem completar campos tributários', async () => {
    const result = await issueNfseHomologationSim(input(DPS_ME_EPP));
    assert.equal(result.mode, 'sim');
    assert.equal(result.tpAmb, 2);
    assert.equal(result.accountingPlaceholders, false);
    assert.equal(result.schemaValidated20261124, true);
    assert.ok(result.idDps45.startsWith('DPS'));
    assert.equal(result.idConsulta42.length, 42);
    assert.ok(result.nfseXml.includes('NFSe'));
    assert.match(result.dpsXml20261124, /<pTotTribSN>4\.50<\/pTotTribSN>/);
    assert.doesNotMatch(result.dpsXml20261124, /<IBSCBS>/);
  });

  it('PJ não optante com pTotTrib e retenção chega assim ao XML', async () => {
    const result = await issueNfseHomologationSim(
      input({
        ...DPS_ME_EPP,
        prestador: { CNPJ: '11222333000181', regTrib: { opSimpNac: '1', regEspTrib: '0' } },
        tomador: { CNPJ: '12ABC34501DE35', xNome: 'Canil Alfa LTDA' },
        tributacao: {
          issqn: { tribISSQN: '1', tpRetISSQN: '2' },
          totTrib: { pTotTrib: { pTotTribFed: '8.65', pTotTribEst: '0.00', pTotTribMun: '3.00' } },
        },
      }),
    );
    assert.match(result.dpsXml20261124, /<toma><CNPJ>12ABC34501DE35<\/CNPJ>/);
    assert.match(result.dpsXml20261124, /<opSimpNac>1<\/opSimpNac>/);
    assert.match(result.dpsXml20261124, /<tpRetISSQN>2<\/tpRetISSQN>/);
    assert.match(result.dpsXml20261124, /<pTotTribFed>8\.65<\/pTotTribFed>/);
  });

  it('não optante com pAliq é recusado (E0617): alíquota vem do parâmetro municipal', async () => {
    await assert.rejects(
      () =>
        issueNfseHomologationSim(
          input({
            ...DPS_ME_EPP,
            prestador: { CNPJ: '11222333000181', regTrib: { opSimpNac: '1', regEspTrib: '0' } },
            tributacao: {
              issqn: { tribISSQN: '1', tpRetISSQN: '1', pAliq: '3.00' },
              totTrib: { pTotTrib: { pTotTribFed: '8.65', pTotTribEst: '0.00', pTotTribMun: '3.00' } },
            },
          }),
        ),
      /E0617/,
    );
  });

  it('combinação proibida pelo regime é recusada antes do simulador', async () => {
    await assert.rejects(
      () =>
        issueNfseHomologationSim(
          input({
            ...DPS_ME_EPP,
            prestador: { CNPJ: '11222333000181', regTrib: { opSimpNac: '2', regEspTrib: '0' } },
          }),
        ),
      /E0710/,
    );
  });

  it('rejeita CNPJ inválido sem chamar o simulador', async () => {
    await assert.rejects(
      () =>
        issueNfseHomologationSim(
          input({ ...DPS_ME_EPP, prestador: { ...DPS_ME_EPP.prestador, CNPJ: '123' } }),
        ),
      /CNPJ/,
    );
  });
});
