import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FiscalBlockedError } from '../fiscalBlock';
import {
  resolveNfseDps,
  type NfseApprovedEmitterConfig,
  type NfseApprovedProfileVersion,
  type NfseDpsData,
  type ResolveNfseDpsInput,
} from '../fiscalNfseTaxResolution';
import type { ResolvedFiscalTomador } from '../fiscalTomador';

const EMITTER = {
  cnpj: '11.222.333/0001-81',
  im: '12345678',
  legal_name: 'Clínica Teste LTDA',
  tax_regime: 'simples_me_epp',
  address_cmun: '3513009',
};
const CONFIG_ME_EPP: NfseApprovedEmitterConfig = {
  id: 'cfg-1',
  approval_status: 'approved',
  environment: 'homologation',
  nfse_serie: '1',
  nfse_op_simp_nac: 3,
  nfse_reg_ap_trib_sn: 1,
  nfse_reg_esp_trib: 0,
  nfse_tot_trib_mode: 'p_tot_trib_sn',
  nfse_p_tot_trib_sn: '4.50',
  nfse_p_tot_trib_fed: null,
  nfse_p_tot_trib_est: null,
  nfse_p_tot_trib_mun: null,
};
const PROFILE: NfseApprovedProfileVersion = {
  id: 'pv-1',
  approval_status: 'approved',
  has_valid_tax_codes: true,
  c_trib_nac: '050801',
  c_trib_mun: null,
  nbs: null,
  iss_trib_issqn: 1,
  iss_tp_ret_issqn: 1,
  iss_p_aliq: null,
};
const PF: ResolvedFiscalTomador = {
  kind: 'cpf',
  taxId: '11144477735',
  name: 'Maria Tutora',
  hubGuardianId: 'g1',
  source: 'guardian',
};
const PJ: ResolvedFiscalTomador = {
  kind: 'cnpj',
  taxId: '12ABC34501DE35',
  name: 'Canil Alfa LTDA',
  hubGuardianId: 'g2',
  source: 'guardian',
};

function input(over: Partial<ResolveNfseDpsInput> = {}): ResolveNfseDpsInput {
  return {
    emitter: EMITTER,
    config: CONFIG_ME_EPP,
    tomador: PF,
    serie: '1',
    nDPS: 208650,
    lines: [
      { description: 'Consulta', quantity: 1, grossCents: 15000, discountCents: 0, profileVersion: PROFILE },
    ],
    ...over,
  };
}

type Montar = (d: unknown, o: unknown) => Promise<{ ok: boolean; valor?: { xml: string }; ocorrencias?: unknown }>;
let montar: Montar;

async function xmlOf(dps: NfseDpsData): Promise<string> {
  const clock = { agora: () => new Date('2026-12-09T10:00:00-03:00') };
  const r = await montar(dps, { ambiente: 'homologacao', tempo: { emissao: clock, fatoGerador: clock } });
  assert.equal(r.ok, true, JSON.stringify(r.ocorrencias));
  return r.valor!.xml;
}

function blockedWith(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof FiscalBlockedError);
    assert.equal(e.code, 'FISCAL_TAX_DATA_INCOMPLETE');
    assert.match(`${e.message} ${e.actions.join(' ')}`, pattern);
    assert.ok(e.actions.length > 0);
    return true;
  });
}

describe('resolveNfseDps — configuração aprovada chega ao XML', () => {
  before(async () => {
    // O paths do tsconfig aponta o pacote para stubs de tipo; o teste usa o motor compilado.
    const dist = path.resolve(__dirname, '../../../../../../packages/fiscal-engine/dist/nfse/index.js');
    const mod = (await import(pathToFileURL(dist).href)) as { montarDps20261124: Montar };
    montar = mod.montarDps20261124;
  });

  it('ME/EPP: regTrib, regApTribSN e pTotTribSN vêm da configuração', async () => {
    const xml = await xmlOf(resolveNfseDps(input()));
    assert.match(xml, /<opSimpNac>3<\/opSimpNac><regApTribSN>1<\/regApTribSN><regEspTrib>0<\/regEspTrib>/);
    assert.match(xml, /<pTotTribSN>4\.50<\/pTotTribSN>/);
    assert.match(xml, /<nDPS>208650<\/nDPS>/);
    assert.match(xml, /<toma><CPF>11144477735<\/CPF><xNome>Maria Tutora<\/xNome>/);
  });

  it('alterar pTotTribSN, regApTribSN e regEspTrib altera o XML', async () => {
    const xml = await xmlOf(
      resolveNfseDps(
        input({
          config: { ...CONFIG_ME_EPP, nfse_p_tot_trib_sn: 6, nfse_reg_ap_trib_sn: 2, nfse_reg_esp_trib: 6 },
        }),
      ),
    );
    assert.match(xml, /<regApTribSN>2<\/regApTribSN><regEspTrib>6<\/regEspTrib>/);
    assert.match(xml, /<pTotTribSN>6\.00<\/pTotTribSN>/);
  });

  it('não optante: opSimpNac=1 e pTotTrib federal/estadual/municipal', async () => {
    const xml = await xmlOf(
      resolveNfseDps(
        input({
          emitter: { ...EMITTER, tax_regime: 'normal' },
          config: {
            ...CONFIG_ME_EPP,
            nfse_op_simp_nac: 1,
            nfse_reg_ap_trib_sn: null,
            nfse_tot_trib_mode: 'p_tot_trib',
            nfse_p_tot_trib_sn: null,
            nfse_p_tot_trib_fed: '8.65',
            nfse_p_tot_trib_est: 0,
            nfse_p_tot_trib_mun: '2.5',
          },
        }),
      ),
    );
    assert.match(xml, /<opSimpNac>1<\/opSimpNac><regEspTrib>0<\/regEspTrib>/);
    assert.match(xml, /<pTotTribFed>8\.65<\/pTotTribFed><pTotTribEst>0\.00<\/pTotTribEst><pTotTribMun>2\.50<\/pTotTribMun>/);
    assert.doesNotMatch(xml, /pTotTribSN|indTotTrib/);
  });

  it('MEI: opSimpNac=2 e indTotTrib=0', async () => {
    const xml = await xmlOf(
      resolveNfseDps(
        input({
          emitter: { ...EMITTER, tax_regime: 'simples_mei' },
          config: {
            ...CONFIG_ME_EPP,
            nfse_op_simp_nac: 2,
            nfse_reg_ap_trib_sn: null,
            nfse_tot_trib_mode: 'ind_tot_trib_zero',
            nfse_p_tot_trib_sn: null,
          },
        }),
      ),
    );
    assert.match(xml, /<opSimpNac>2<\/opSimpNac>/);
    assert.match(xml, /<indTotTrib>0<\/indTotTrib>/);
  });

  it('ISS do perfil (tributação, retenção e alíquota) chega ao XML', async () => {
    const xml = await xmlOf(
      resolveNfseDps(
        input({
          lines: [
            {
              description: 'Banho',
              quantity: 1,
              grossCents: 8000,
              discountCents: 0,
              profileVersion: { ...PROFILE, iss_trib_issqn: 4, iss_tp_ret_issqn: 2, iss_p_aliq: '2.79' },
            },
          ],
          tomador: PJ,
        }),
      ),
    );
    assert.match(xml, /<tribISSQN>4<\/tribISSQN><tpRetISSQN>2<\/tpRetISSQN><pAliq>2\.79<\/pAliq>/);
    assert.match(xml, /<toma><CNPJ>12ABC34501DE35<\/CNPJ><xNome>Canil Alfa LTDA<\/xNome>/);
  });

  it('vários itens do mesmo perfil somam valores e desconto incondicionado', async () => {
    const xml = await xmlOf(
      resolveNfseDps(
        input({
          lines: [
            { description: 'Consulta', quantity: 1, grossCents: 15000, discountCents: 1500, profileVersion: PROFILE },
            { description: 'Retorno', quantity: 2, grossCents: 10000, discountCents: 0, profileVersion: { ...PROFILE, id: 'pv-1b' } },
          ],
        }),
      ),
    );
    assert.match(xml, /<vServ>250\.00<\/vServ>/);
    assert.match(xml, /<vDescIncond>15\.00<\/vDescIncond>/);
    assert.match(xml, /<xDescServ>Consulta; 2x Retorno<\/xDescServ>/);
  });

  it('substituição usa a chave e o motivo informados, sem valores padrão', async () => {
    const ch = '351300921122233300018100000000000000000000000000001'.slice(0, 50);
    const dps = resolveNfseDps(input({ substitution: { chSubstda: ch, cMotivo: '01' } }));
    assert.deepEqual(dps.substituicao, { chSubstda: ch, cMotivo: '01' });
  });
});

describe('resolveNfseDps — bloqueios acionáveis em vez de constantes', () => {
  it('regime do emitente desconhecido bloqueia', () => {
    blockedWith(() => resolveNfseDps(input({ emitter: { ...EMITTER, tax_regime: 'unknown' } })), /regime tributário/);
  });

  it('sem configuração aprovada bloqueia', () => {
    blockedWith(() => resolveNfseDps(input({ config: null })), /configuração tributária aprovada/);
    blockedWith(
      () => resolveNfseDps(input({ config: { ...CONFIG_ME_EPP, approval_status: 'draft' } })),
      /configuração tributária aprovada/,
    );
  });

  it('regime alterado depois da aprovação bloqueia', () => {
    blockedWith(
      () => resolveNfseDps(input({ emitter: { ...EMITTER, tax_regime: 'normal' } })),
      /opSimpNac=3, mas o regime atual do emitente é normal/,
    );
  });

  it('totTrib incompatível com o regime bloqueia (E0710/E0712/E0713)', () => {
    blockedWith(
      () => resolveNfseDps(input({ config: { ...CONFIG_ME_EPP, nfse_tot_trib_mode: 'ind_tot_trib_zero' } })),
      /incompatível com opSimpNac=3/,
    );
  });

  it('item sem perfil aprovado, com código inválido ou de perfis diferentes bloqueia', () => {
    blockedWith(
      () =>
        resolveNfseDps(
          input({ lines: [{ description: 'Vacina', quantity: 1, grossCents: 100, discountCents: 0, profileVersion: null }] }),
        ),
      /Vacina: sem perfil tributário aprovado/,
    );
    blockedWith(
      () =>
        resolveNfseDps(
          input({
            lines: [
              { description: 'Consulta', quantity: 1, grossCents: 100, discountCents: 0, profileVersion: { ...PROFILE, c_trib_nac: '05938' } },
            ],
          }),
        ),
      /cTribNac "05938" inválido/,
    );
    blockedWith(
      () =>
        resolveNfseDps(
          input({
            lines: [
              { description: 'Consulta', quantity: 1, grossCents: 100, discountCents: 0, profileVersion: PROFILE },
              { description: 'Banho', quantity: 1, grossCents: 100, discountCents: 0, profileVersion: { ...PROFILE, id: 'pv-2', c_trib_nac: '060101' } },
            ],
          }),
        ),
      /NFS-e separadas/,
    );
  });

  it('alíquota para não optante, imunidade e retenção por intermediário bloqueiam', () => {
    const normal = {
      emitter: { ...EMITTER, tax_regime: 'normal' },
      config: {
        ...CONFIG_ME_EPP,
        nfse_op_simp_nac: 1,
        nfse_reg_ap_trib_sn: null,
        nfse_tot_trib_mode: 'p_tot_trib',
        nfse_p_tot_trib_fed: 1,
        nfse_p_tot_trib_est: 0,
        nfse_p_tot_trib_mun: 2,
      },
    };
    blockedWith(
      () =>
        resolveNfseDps(
          input({
            ...normal,
            lines: [{ description: 'C', quantity: 1, grossCents: 100, discountCents: 0, profileVersion: { ...PROFILE, iss_p_aliq: 2 } }],
          }),
        ),
      /E0617/,
    );
    blockedWith(
      () =>
        resolveNfseDps(
          input({ lines: [{ description: 'C', quantity: 1, grossCents: 100, discountCents: 0, profileVersion: { ...PROFILE, iss_trib_issqn: 2 } }] }),
        ),
      /imunidade/,
    );
    blockedWith(
      () =>
        resolveNfseDps(
          input({ lines: [{ description: 'C', quantity: 1, grossCents: 100, discountCents: 0, profileVersion: { ...PROFILE, iss_tp_ret_issqn: 3 } }] }),
        ),
      /intermediário/,
    );
  });

  it('desconto que zera o documento e substituição sem chave válida bloqueiam', () => {
    blockedWith(
      () =>
        resolveNfseDps(
          input({ lines: [{ description: 'C', quantity: 1, grossCents: 100, discountCents: 100, profileVersion: PROFILE }] }),
        ),
      /líquido do documento/,
    );
    blockedWith(
      () => resolveNfseDps(input({ substitution: { chSubstda: '123', cMotivo: '99', xMotivo: 'curto' } })),
      /chave da NFS-e substituída inválida; motivo "outros"/,
    );
  });
});
