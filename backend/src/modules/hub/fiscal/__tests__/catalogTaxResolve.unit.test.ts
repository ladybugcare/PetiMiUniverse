import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CatalogTaxResolveResult } from '../fiscalRepository';

/** Espelha a regra de bloqueio da UI/API: só `ready` libera emissão com catálogo. */
function canEmitFromCatalogTax(result: Pick<CatalogTaxResolveResult, 'outcome' | 'version'>): boolean {
  if (result.outcome !== 'ready') return false;
  return Boolean(result.version?.has_valid_tax_codes);
}

describe('catalog tax resolve — política sem fallback', () => {
  it('bloqueia missing_link / unapproved / invalid_codes / deferred', () => {
    for (const outcome of [
      'missing_link',
      'unapproved',
      'invalid_codes',
      'tables_unavailable',
      'deferred',
    ] as const) {
      assert.equal(
        canEmitFromCatalogTax({
          outcome,
          version: null,
        }),
        false,
      );
    }
  });

  it('defer explícito nunca é tratado como ready', () => {
    assert.equal(
      canEmitFromCatalogTax({
        outcome: 'deferred',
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
        },
      }),
      false,
    );
  });

  it('libera apenas ready com códigos válidos', () => {
    assert.equal(
      canEmitFromCatalogTax({
        outcome: 'ready',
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
        },
      }),
      true,
    );
    assert.equal(
      canEmitFromCatalogTax({
        outcome: 'ready',
        version: {
          id: 'v1',
          version_no: 1,
          approval_status: 'approved',
          has_valid_tax_codes: false,
          c_trib_nac: null,
          c_trib_mun: null,
          nbs: null,
          ncm: null,
          cest: null,
          cfop: null,
          csosn: null,
        },
      }),
      false,
    );
  });
});
