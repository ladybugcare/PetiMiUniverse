import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  resolveCatalogTaxFromData,
  type CatalogLinkRow,
  type CatalogTaxData,
  type CatalogVersionRow,
} from '../fiscalCatalogTaxResolver';

const E1 = 'emitter-1';

function version(profileId: string, over: Partial<CatalogVersionRow> = {}): CatalogVersionRow {
  return {
    id: `v-${profileId}`,
    fiscal_tax_profile_id: profileId,
    version_no: 1,
    approval_status: 'approved',
    has_valid_tax_codes: true,
    c_trib_nac: '050801',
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
    ...over,
  };
}

function link(over: Partial<CatalogLinkRow>): CatalogLinkRow {
  return {
    id: Math.random().toString(36),
    fiscal_tax_profile_id: null,
    hub_service_type_id: null,
    hub_inventory_item_id: null,
    hub_service_group_id: null,
    binding_mode: 'specific',
    fiscal_emitter_id: E1,
    effective_from: '2026-11-01T00:00:00Z',
    ...over,
  };
}

function data(over: Partial<CatalogTaxData> = {}): CatalogTaxData {
  return {
    emitterId: E1,
    links: [
      link({ hub_service_type_id: 'svc-specific', fiscal_tax_profile_id: 'p-vet' }),
      link({ hub_service_type_id: 'svc-defer', binding_mode: 'defer' }),
      link({ hub_service_group_id: 'grp-banho', fiscal_tax_profile_id: 'p-banho', binding_mode: 'inherit' }),
      link({ hub_service_type_id: 'svc-legacy', fiscal_tax_profile_id: 'p-legacy' }),
      link({ hub_service_type_id: 'svc-other-emitter', fiscal_tax_profile_id: 'p-filial' }),
      link({ hub_inventory_item_id: 'item-1', fiscal_tax_profile_id: 'p-racao' }),
    ],
    serviceGroupSlugById: new Map([
      ['svc-defer', 'banho'],
      ['svc-group', 'banho'],
      ['svc-nogroup', null],
    ]),
    groupIdBySlug: new Map([['banho', 'grp-banho']]),
    profiles: new Map([
      ['p-vet', { id: 'p-vet', code: 'VET', name: 'Vet', profile_kind: 'service', target_model: 'nfse', fiscal_emitter_id: E1 }],
      ['p-banho', { id: 'p-banho', code: 'BT', name: 'Banho', profile_kind: 'service', target_model: 'nfse', fiscal_emitter_id: E1 }],
      ['p-legacy', { id: 'p-legacy', code: 'LEG', name: 'Legado', profile_kind: 'service', target_model: 'nfse', fiscal_emitter_id: E1 }],
      ['p-filial', { id: 'p-filial', code: 'FIL', name: 'Filial', profile_kind: 'service', target_model: 'nfse', fiscal_emitter_id: 'emitter-2' }],
      ['p-racao', { id: 'p-racao', code: 'RAC', name: 'Ração', profile_kind: 'product', target_model: 'nfce', fiscal_emitter_id: E1 }],
    ]),
    versions: new Map([
      ['p-vet', version('p-vet')],
      ['p-banho', version('p-banho', { c_trib_nac: '060101' })],
      ['p-legacy', version('p-legacy', { c_trib_nac: '05938', iss_trib_issqn: null, iss_tp_ret_issqn: null })],
      ['p-racao', version('p-racao', { c_trib_nac: null, iss_trib_issqn: null, iss_tp_ret_issqn: null, ncm: '23091000', cfop: '5102', csosn: '102' })],
    ]),
    ...over,
  };
}

describe('resolução de perfil em lote — hierarquia', () => {
  it('vínculo específico aprovado fica pronto', () => {
    const r = resolveCatalogTaxFromData(data(), { kind: 'service', hubServiceTypeId: 'svc-specific' });
    assert.equal(r.outcome, 'ready');
    assert.equal(r.resolution_origin, 'service_specific');
    assert.equal(r.version?.c_trib_nac, '050801');
  });

  it('adiamento explícito bloqueia herança do grupo', () => {
    const r = resolveCatalogTaxFromData(data(), { kind: 'service', hubServiceTypeId: 'svc-defer' });
    assert.equal(r.outcome, 'deferred');
  });

  it('sem vínculo específico herda o padrão do grupo do emitente', () => {
    const r = resolveCatalogTaxFromData(data(), { kind: 'service', hubServiceTypeId: 'svc-group' });
    assert.equal(r.outcome, 'ready');
    assert.equal(r.resolution_origin, 'service_group_default');
    assert.equal(r.hub_service_group_id, 'grp-banho');
  });

  it('serviço sem grupo nem vínculo fica pendente', () => {
    assert.equal(
      resolveCatalogTaxFromData(data(), { kind: 'service', hubServiceTypeId: 'svc-nogroup' }).outcome,
      'missing_link',
    );
  });

  it('versão aprovada legada com cTribNac de 5 dígitos aparece como códigos inválidos', () => {
    const r = resolveCatalogTaxFromData(data(), { kind: 'service', hubServiceTypeId: 'svc-legacy' });
    assert.equal(r.outcome, 'invalid_codes');
    assert.match(r.guidance, /cTribNac "05938" inválido/);
  });

  it('perfil de outro emitente não é usado', () => {
    const r = resolveCatalogTaxFromData(data(), { kind: 'service', hubServiceTypeId: 'svc-other-emitter' });
    assert.equal(r.outcome, 'missing_profile');
    assert.match(r.guidance, /outro emitente/);
  });

  it('produto com perfil NFC-e aprovado fica pronto; sem vínculo fica pendente', () => {
    assert.equal(resolveCatalogTaxFromData(data(), { kind: 'product', hubInventoryItemId: 'item-1' }).outcome, 'ready');
    assert.equal(
      resolveCatalogTaxFromData(data(), { kind: 'product', hubInventoryItemId: 'item-x' }).outcome,
      'missing_link',
    );
  });

  it('perfil sem versão aprovada vigente fica não aprovado', () => {
    const d = data();
    d.versions.delete('p-vet');
    assert.equal(
      resolveCatalogTaxFromData(d, { kind: 'service', hubServiceTypeId: 'svc-specific' }).outcome,
      'unapproved',
    );
  });

  it('vínculo mais recente prevalece', () => {
    const d = data();
    d.links.push(
      link({ hub_service_type_id: 'svc-specific', binding_mode: 'defer', effective_from: '2026-12-01T00:00:00Z' }),
    );
    assert.equal(
      resolveCatalogTaxFromData(d, { kind: 'service', hubServiceTypeId: 'svc-specific' }).outcome,
      'deferred',
    );
  });

  it('tabelas indisponíveis não inventam códigos', () => {
    assert.equal(
      resolveCatalogTaxFromData(data({ tablesUnavailable: true }), { kind: 'service', hubServiceTypeId: 'svc-specific' })
        .outcome,
      'tables_unavailable',
    );
  });
});
