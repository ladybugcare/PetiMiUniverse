import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeHasValidTaxCodes } from '../fiscalTaxCodeValidation';

/**
 * Espelha a política de UI/API para destravar rascunhos incompletos:
 * - só editar se ainda for draft
 * - só remover se nunca houve approved/superseded
 */
function canEditVersion(approvalStatus: string): boolean {
  return approvalStatus === 'draft';
}

function canDeleteProfile(versionStatuses: string[], linkCount: number): {
  ok: boolean;
  reason?: string;
} {
  if (versionStatuses.some((s) => s === 'approved' || s === 'superseded')) {
    return {
      ok: false,
      reason: 'já liberado',
    };
  }
  if (linkCount > 0) {
    return { ok: false, reason: 'ainda vinculado' };
  }
  return { ok: true };
}

describe('reparo de rascunho de perfil tributário', () => {
  it('permite editar apenas draft', () => {
    assert.equal(canEditVersion('draft'), true);
    assert.equal(canEditVersion('approved'), false);
    assert.equal(canEditVersion('superseded'), false);
  });

  it('permite remover perfil só com drafts e sem vínculos', () => {
    assert.deepEqual(canDeleteProfile(['draft'], 0), { ok: true });
    assert.equal(canDeleteProfile(['draft', 'approved'], 0).ok, false);
    assert.equal(canDeleteProfile(['draft'], 1).ok, false);
  });

  it('após completar cTribNac e o ISS (tributação + retenção) o draft fica pronto para approve', () => {
    assert.equal(computeHasValidTaxCodes('nfse', { c_trib_nac: null }), false);
    assert.equal(computeHasValidTaxCodes('nfse', { c_trib_nac: '050801' }), false);
    assert.equal(
      computeHasValidTaxCodes('nfse', { c_trib_nac: '050801', iss_trib_issqn: 1, iss_tp_ret_issqn: 1 }),
      true,
    );
  });
});
