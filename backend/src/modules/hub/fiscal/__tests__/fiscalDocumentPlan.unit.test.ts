import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertPlanConservation,
  planFiscalDocuments,
  type FiscalPlanItemInput,
} from '../fiscalDocumentPlan';
import type { CatalogTaxResolveResult } from '../fiscalRepository';

function readyNfse(overrides?: Partial<CatalogTaxResolveResult['version']>): CatalogTaxResolveResult {
  return {
    outcome: 'ready',
    guidance: 'ok',
    fatia_5_operational_integration: false,
    resolution_origin: 'service_specific',
    hub_service_group_id: null,
    binding_mode: 'specific',
    profile: {
      id: 'p1',
      code: 'SVC',
      name: 'Serviço',
      profile_kind: 'service',
      target_model: 'nfse',
    },
    version: {
      id: 'v1',
      version_no: 1,
      approval_status: 'approved',
      has_valid_tax_codes: true,
      c_trib_nac: '010101',
      c_trib_mun: null,
      nbs: null,
      ncm: null,
      cest: null,
      cfop: null,
      csosn: null,
      pis_cst: null,
      cofins_cst: null,
      iss_trib_issqn: 1,
      iss_tp_ret_issqn: 1,
      iss_p_aliq: null,
      ...overrides,
    },
  };
}

function readyNfce(overrides?: Partial<CatalogTaxResolveResult['version']>): CatalogTaxResolveResult {
  return {
    outcome: 'ready',
    guidance: 'ok',
    fatia_5_operational_integration: false,
    resolution_origin: 'inventory_item',
    hub_service_group_id: null,
    binding_mode: 'specific',
    profile: {
      id: 'p2',
      code: 'PROD',
      name: 'Produto',
      profile_kind: 'product',
      target_model: 'nfce',
    },
    version: {
      id: 'v2',
      version_no: 1,
      approval_status: 'approved',
      has_valid_tax_codes: true,
      c_trib_nac: null,
      c_trib_mun: null,
      nbs: null,
      ncm: '30049099',
      cest: null,
      cfop: '5102',
      csosn: '102',
      pis_cst: null,
      cofins_cst: null,
      iss_trib_issqn: null,
      iss_tp_ret_issqn: null,
      iss_p_aliq: null,
      ...overrides,
    },
  };
}

function item(
  partial: Omit<FiscalPlanItemInput, 'tomadorTaxIdDigits' | 'tomadorNome' | 'emitterCmun'> &
    Partial<Pick<FiscalPlanItemInput, 'tomadorTaxIdDigits' | 'tomadorNome' | 'emitterCmun'>>,
): FiscalPlanItemInput {
  return {
    tomadorTaxIdDigits: '12345678909',
    tomadorNome: 'Tutor',
    emitterCmun: '3550308',
    ...partial,
  };
}

describe('planFiscalDocuments', () => {
  it('agrupa NFS-e só por compatibilidade fiscal (não por profile id)', () => {
    const a = item({
      key: 's1',
      kind: 'service',
      description: 'Banho',
      netCents: 1000,
      resolve: readyNfse(),
    });
    const b = item({
      key: 's2',
      kind: 'service',
      description: 'Tosa',
      netCents: 2000,
      resolve: {
        ...readyNfse(),
        profile: {
          id: 'outro-perfil-mesmo-codigo',
          code: 'OUTRO',
          name: 'Outro',
          profile_kind: 'service',
          target_model: 'nfse',
        },
      },
    });
    const plan = planFiscalDocuments([a, b]);
    assert.equal(plan.documents.length, 1);
    assert.equal(plan.documents[0]!.model, 'nfse');
    assert.deepEqual(plan.documents[0]!.item_keys, ['s1', 's2']);
    assert.equal(plan.totals.total_net_cents, 3000);
    assert.equal(assertPlanConservation([a, b], plan), true);
  });

  it('separa NFS-e quando cTribNac diverge', () => {
    const a = item({
      key: 's1',
      kind: 'service',
      description: 'A',
      netCents: 1000,
      resolve: readyNfse({ c_trib_nac: '010101' }),
    });
    const b = item({
      key: 's2',
      kind: 'service',
      description: 'B',
      netCents: 1500,
      resolve: readyNfse({ c_trib_nac: '020202' }),
    });
    const plan = planFiscalDocuments([a, b]);
    assert.equal(plan.documents.length, 2);
    assert.equal(plan.totals.nfse_count, 2);
    assert.equal(assertPlanConservation([a, b], plan), true);
  });

  it('separa NFS-e quando retenção ou alíquota do ISS divergem', () => {
    const a = item({ key: 's1', kind: 'service', description: 'A', netCents: 1000, resolve: readyNfse() });
    const b = item({
      key: 's2',
      kind: 'service',
      description: 'B',
      netCents: 1500,
      resolve: readyNfse({ id: 'v9', iss_tp_ret_issqn: 2 }),
    });
    const c = item({
      key: 's3',
      kind: 'service',
      description: 'C',
      netCents: 500,
      resolve: readyNfse({ id: 'v8', iss_p_aliq: '2.5' }),
    });
    const plan = planFiscalDocuments([a, b, c]);
    assert.equal(plan.totals.nfse_count, 3);
    assert.equal(assertPlanConservation([a, b, c], plan), true);
  });

  it('venda mista planeja NFS-e para serviços e um NFC-e multi-item para produtos', () => {
    const plan = planFiscalDocuments([
      item({ key: 's1', kind: 'service', description: 'Consulta', netCents: 15000, resolve: readyNfse() }),
      item({ key: 'p1', kind: 'product', description: 'Ração', netCents: 5180, resolve: readyNfce() }),
      item({ key: 'p2', kind: 'product', description: 'Vermífugo', netCents: 4000, resolve: readyNfce({ id: 'v3', csosn: '500' }) }),
    ]);
    assert.equal(plan.totals.nfse_count, 1);
    assert.equal(plan.totals.nfce_count, 1);
    assert.deepEqual(plan.documents.find((d) => d.model === 'nfce')!.item_keys, ['p1', 'p2']);
    assert.equal(plan.totals.total_net_cents, 24180);
  });

  it('mantém produtos em um NFC-e e bloqueia pendentes', () => {
    const ready = item({
      key: 'p1',
      kind: 'product',
      description: 'Ração',
      netCents: 5000,
      resolve: readyNfce(),
    });
    const blocked = item({
      key: 'p2',
      kind: 'product',
      description: 'Sem perfil',
      netCents: 1000,
      resolve: {
        outcome: 'missing_link',
        guidance: 'Sem vínculo',
        fatia_5_operational_integration: false,
        resolution_origin: null,
        hub_service_group_id: null,
        binding_mode: null,
        profile: null,
        version: null,
      },
    });
    const plan = planFiscalDocuments([ready, blocked]);
    assert.equal(plan.documents.length, 1);
    assert.equal(plan.documents[0]!.model, 'nfce');
    assert.equal(plan.blocked_items.length, 1);
    assert.equal(plan.totals.blocked_count, 1);
    assert.equal(plan.totals.total_net_cents, 5000);
    assert.equal(assertPlanConservation([ready, blocked], plan), true);
  });

  it('bloqueia defer sem cair em herança implícita no plano', () => {
    const deferred = item({
      key: 's-defer',
      kind: 'service',
      description: 'Adiado',
      netCents: 800,
      resolve: {
        outcome: 'deferred',
        guidance: 'Adiado de propósito',
        fatia_5_operational_integration: false,
        resolution_origin: null,
        hub_service_group_id: null,
        binding_mode: 'defer',
        profile: null,
        version: null,
      },
    });
    const plan = planFiscalDocuments([deferred]);
    assert.equal(plan.documents.length, 0);
    assert.equal(plan.blocked_items[0]!.reason.includes('Adiado'), true);
  });
});
