import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { issueNfceHomologationSim, type NfceHomologSimIssueInput } from './homologationSimIssue.js';

const RACAO = {
  cProd: 'SKU-123',
  xProd: 'Ração premium 1kg',
  ncm: '23091000',
  cfop: '5102',
  csosn: '102',
  uCom: 'UN',
  qComMilli: 2000,
  vUnComCents: 2590,
};
const VERMIFUGO = {
  cProd: 'SKU-9',
  xProd: 'Vermífugo',
  ncm: '30049099',
  cfop: '5102',
  csosn: '500',
  cest: '1300100',
  uCom: 'UN',
  qComMilli: 1000,
  vUnComCents: 4500,
  vDescCents: 500,
};

function base(over: Partial<NfceHomologSimIssueInput> = {}): NfceHomologSimIssueInput {
  return {
    emitCnpj: '11222333000181',
    emitIe: '123456789012',
    cMun: '3550308',
    crt: '1',
    serie: 1,
    nNF: 41,
    items: [RACAO, VERMIFUGO],
    payments: [{ tPag: '17', vPagCents: 2 * 2590 + 4500 - 500 }],
    ...over,
  };
}

describe('issueNfceHomologationSim', () => {
  it('monta NFC-e multi-item com desconto, totais e CRT da configuração', () => {
    const result = issueNfceHomologationSim(base({ contingencyNNF: 42 }));
    assert.equal(result.mode, 'sim');
    assert.equal(result.tpAmb, 2);
    assert.equal(result.governmentLive, false);
    assert.equal(result.accountingPlaceholders, false);
    assert.equal(result.draft.crt, '1');
    assert.equal(result.draft.items.length, 2);
    assert.equal(result.draft.items[0]!.qCom, '2.0000');
    assert.equal(result.draft.items[0]!.vProd, '51.80');
    assert.equal(result.draft.items[1]!.vDesc, '5.00');
    assert.equal(result.draft.items[1]!.cest, '1300100');
    assert.deepEqual(result.draft.totals, { vProd: '96.80', vDesc: '5.00', vNF: '91.80' });
    assert.equal(result.contingencyDraft!.tpEmis, 9);
    assert.equal(result.contingencyDraft!.nNF, 42);
  });

  it('preserva CNPJ alfanumérico do emitente (letras não são descartadas)', () => {
    const result = issueNfceHomologationSim(base({ emitCnpj: '12.ABC.345/01DE-35' }));
    assert.equal(result.draft.emitCnpj, '12ABC34501DE35');
    assert.throws(() => issueNfceHomologationSim(base({ emitCnpj: '12.ABC.345/01DE' })), /CNPJ do emitente/);
  });

  it('sem número reservado não monta contingência (não inventa nNF)', () => {
    assert.equal(issueNfceHomologationSim(base()).contingencyDraft, null);
  });

  it('pagamento diferente do total bloqueia', () => {
    assert.throws(
      () => issueNfceHomologationSim(base({ payments: [{ tPag: '17', vPagCents: 9680 }] })),
      /pagamentos \(96\.80\) diferem do total da nota \(91\.80\)/,
    );
  });

  it('bloqueia item sem CSOSN/NCM em vez de completar código', () => {
    assert.throws(
      () =>
        issueNfceHomologationSim(
          base({ items: [{ ...RACAO, csosn: undefined, ncm: '' }], payments: [{ tPag: '17', vPagCents: 5180 }] }),
        ),
      /NCM deve ter 8 dígitos; item 1: CSOSN obrigatório/,
    );
  });

  it('regime normal (CRT 3) bloqueia até existir CST de ICMS no perfil', () => {
    assert.throws(() => issueNfceHomologationSim(base({ crt: '3' })), /CRT 3\) exige CST de ICMS/);
  });

  it('desconto maior ou igual ao item bloqueia', () => {
    assert.throws(
      () =>
        issueNfceHomologationSim(
          base({ items: [{ ...VERMIFUGO, vDescCents: 4500 }], payments: [{ tPag: '17', vPagCents: 0 }] }),
        ),
      /desconto deve ser menor/,
    );
  });

  it('rejeita CNPJ inválido', () => {
    assert.throws(() => issueNfceHomologationSim(base({ emitCnpj: '123' })));
  });
});
