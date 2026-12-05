import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { issueNfseHomologationSim } from './homologationSimIssue.js';

describe('issueNfseHomologationSim', () => {
  it('emite NFS-e autorizada no simulador com schema 20261124 validado', async () => {
    const result = await issueNfseHomologationSim({
      cnpj: '11222333000181',
      im: '12345678',
      xNome: 'PETMI CLINICA E PET SHOP LTDA',
      cMun: '3550308',
      xMun: 'Sao Paulo',
      cTribNac: '050801',
      xDescServ: 'Banho e tosa higienica - homologacao Hub (placeholder tecnico)',
      vServ: '120.00',
      serie: '1',
      nDPS: '1001',
      tomador: { cpf: '11144477735', xNome: 'Tomador Teste Homologacao' },
      clockIso: '2026-12-01T14:10:00-03:00',
    });

    assert.equal(result.mode, 'sim');
    assert.equal(result.tpAmb, 2);
    assert.equal(result.environment, 'homologation');
    assert.equal(result.persistence, 'ephemeral_no_fiscal_tables');
    assert.equal(result.gate0Status, 'closed');
    assert.equal(result.schemaValidated20261124, true);
    assert.ok(result.idDps45.startsWith('DPS'));
    assert.equal(result.idConsulta42.length, 42);
    assert.ok(result.accessKey.length > 10);
    assert.ok(result.nfseXml.includes('<NFSe') || result.nfseXml.includes('NFSe'));
    assert.ok(result.dpsXmlByteLength > 100);
    assert.ok(result.nfseXmlByteLength > 100);
  });

  it('rejeita CNPJ inválido sem chamar o simulador', async () => {
    await assert.rejects(
      () =>
        issueNfseHomologationSim({
          cnpj: '123',
          xNome: 'X',
          cMun: '3550308',
          cTribNac: '050801',
          xDescServ: 'y',
          vServ: '10.00',
          tomador: { cpf: '11144477735', xNome: 'T' },
        }),
      /CNPJ/,
    );
  });
});
