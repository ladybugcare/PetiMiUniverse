import { evaluateNfceEligibility, type NfceEligibilityInput } from '../contracts/eligibility';
import { classifyFiscalItem, type FiscalItemClassificationInput } from '../contracts/classification';

function fullEligibleInput(overrides: Partial<NfceEligibilityInput> = {}): NfceEligibilityInput {
  return {
    clinicUnitCount: 1,
    distinctEmitterCnpjsInClinic: ['12345678000199'],
    distinctEmitterIesInClinic: ['111222333444'],
    hasExplicitUnitEmitterLink: true,
    emitterUf: 'SP',
    emitterTaxRegime: 'simples_me_epp',
    hasActiveIe: true,
    hasValidCscForEnvironment: true,
    hasStructuredAddressAndIbge: true,
    operationLocationVerified: true,
    stockSegregationProven: true,
    singleLegalEstablishmentConfirmed: true,
    authorizedParametersReady: true,
    ...overrides,
  };
}

describe('elegibilidade multi-CNPJ e múltiplas unidades (G-04)', () => {
  it('retorna eligible apenas quando todas as comprovações estão satisfeitas', () => {
    const res = evaluateNfceEligibility(fullEligibleInput());
    expect(res.outcome).toBe('eligible');
    expect(res.reasons).toEqual([]);
    expect(res.suggestedPendingAction).toBeNull();
    expect(res.nfseAllowedWithExplicitLink).toBe(true);
  });

  it('NÃO considera automaticamente elegível uma clínica com múltiplas unidades apenas porque há 1 CNPJ', () => {
    const res = evaluateNfceEligibility(
      fullEligibleInput({
        clinicUnitCount: 2,
        distinctEmitterCnpjsInClinic: ['12345678000199'],
        singleLegalEstablishmentConfirmed: false,
      }),
    );
    expect(res.outcome).toBe('requires_review');
    expect(res.reasons).toContain('multi_unit_single_cnpj_unverified');
  });

  it('retorna requires_review quando falta comprovação de localização da operação ou segregação de estoque', () => {
    const res = evaluateNfceEligibility(
      fullEligibleInput({
        operationLocationVerified: false,
        stockSegregationProven: false,
      }),
    );
    expect(res.outcome).toBe('requires_review');
    expect(res.reasons).toContain('operation_location_unverified');
    expect(res.reasons).toContain('stock_segregation_unverified');
  });

  it('bloqueia NFC-e em multiestabelecimento com estoque compartilhado mesmo com a mesma raiz de CNPJ (matriz/filial)', () => {
    const res = evaluateNfceEligibility(
      fullEligibleInput({
        clinicUnitCount: 2,
        distinctEmitterCnpjsInClinic: ['12345678000199', '12345678000270'],
        distinctEmitterIesInClinic: ['111222333444', '555666777888'],
        stockSegregationProven: false,
      }),
    );
    expect(res.outcome).toBe('blocked');
    expect(res.reasons).toContain('same_cnpj_root_distinct_establishments_shared_inventory');
    expect(res.suggestedPendingAction).toBe('ineligible_nfce_multi_establishment');
  });

  it('bloqueia quando não há vínculo explícito unidade → emitente (sem fallback silencioso)', () => {
    const res = evaluateNfceEligibility(
      fullEligibleInput({ hasExplicitUnitEmitterLink: false }),
    );
    expect(res.outcome).toBe('blocked');
    expect(res.reasons).toContain('missing_unit_emitter_link');
    expect(res.nfseAllowedWithExplicitLink).toBe(false);
  });

  it('bloqueia UF fora de SP e regime Normal fora da V1', () => {
    expect(evaluateNfceEligibility(fullEligibleInput({ emitterUf: 'RJ' })).outcome).toBe('blocked');
    expect(evaluateNfceEligibility(fullEligibleInput({ emitterTaxRegime: 'normal' })).outcome).toBe('blocked');
  });
});

describe('classificação fiscal de itens (G-02 / G-05 / G-09)', () => {
  const approvedRetailProfile = {
    profileId: 'prof-prod',
    profileVersionId: 'prof-prod-v1',
    profileKind: 'product' as const,
    targetModel: 'nfce' as const,
    approvalStatus: 'approved' as const,
    hasValidTaxCodes: true,
  };

  const baseInput: FiscalItemClassificationInput = {
    itemId: 'item-1',
    itemKind: 'product',
    originType: 'retail_product',
    operationalContext: 'retail_sale',
    stockMovementKind: 'sale_out',
    fiscalProfile: approvedRetailProfile,
    contextRuleApproval: 'approved',
  };

  it('classifica venda de balcão com perfil aprovado e códigos válidos para NFC-e', () => {
    const res = classifyFiscalItem(baseInput);
    expect(res).toEqual({
      outcome: 'classified',
      targetModel: 'nfce',
      profileVersionId: 'prof-prod-v1',
      ruleApprovalStatus: 'approved',
    });
  });

  it('gera pendência unapproved_accounting_rule quando regra contábil do contexto ainda não foi aprovada', () => {
    const res = classifyFiscalItem({
      ...baseInput,
      operationalContext: 'package_purchase',
      contextRuleApproval: 'pending_accountant_approval',
    });
    expect(res.outcome).toBe('pending_action');
    if (res.outcome === 'pending_action') {
      expect(res.pendingActionCode).toBe('unapproved_accounting_rule');
      expect(res.ruleApprovalStatus).toBe('pending_accountant_approval');
    }
  });

  it('gera pendência ambiguous_item_classification quando produto de consumo clínico (encounter_out) aponta para NFC-e', () => {
    const res = classifyFiscalItem({
      ...baseInput,
      originType: 'vaccination',
      operationalContext: 'clinical_consumption',
      stockMovementKind: 'encounter_out',
      fiscalProfile: approvedRetailProfile,
      contextRuleApproval: 'approved',
    });
    expect(res.outcome).toBe('pending_action');
    if (res.outcome === 'pending_action') {
      expect(res.pendingActionCode).toBe('ambiguous_item_classification');
    }
  });

  it('gera pendência missing_fiscal_profile quando perfil fiscal não existe (nunca inventa código tributário)', () => {
    const res = classifyFiscalItem({
      ...baseInput,
      fiscalProfile: null,
    });
    expect(res.outcome).toBe('pending_action');
    if (res.outcome === 'pending_action') {
      expect(res.pendingActionCode).toBe('missing_fiscal_profile');
    }
  });

  it('gera pendência ineligible_nfce_recipient para contribuinte ICMS ou operação interestadual', () => {
    const res = classifyFiscalItem({
      ...baseInput,
      recipient: {
        kind: 'company_icms_contributor',
        uf: 'SP',
        requestsNfe55: false,
      },
    });
    expect(res.outcome).toBe('pending_action');
    if (res.outcome === 'pending_action') {
      expect(res.pendingActionCode).toBe('ineligible_nfce_recipient');
    }
  });
});
