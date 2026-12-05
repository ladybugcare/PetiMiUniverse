/**
 * Avaliação de elegibilidade fiscal multi-CNPJ e múltiplas unidades (G-04 / ADR-F02).
 *
 * Princípios revisados:
 * - Não considerar automaticamente elegível uma clínica com múltiplas unidades
 *   apenas porque há um único CNPJ cadastrado.
 * - Exigir comprovação do estabelecimento fiscal real, localização da operação,
 *   vínculo explícito unidade → emitente, segregação de estoque e parâmetros autorizados.
 * - Na ausência de comprovação, retornar `requires_review` ou `blocked`.
 * - Compartilhar a mesma raiz de CNPJ (8 primeiros dígitos — matriz/filial) NÃO torna
 *   a operação elegível à NFC-e com estoque compartilhado.
 */

import type { FiscalPendingActionCode } from './states.js';

export type NfceEligibilityOutcome = 'eligible' | 'requires_review' | 'blocked';

export type NfceEligibilityReasonCode =
  | 'missing_unit_emitter_link'
  | 'emitter_uf_not_sp'
  | 'missing_ie_or_csc'
  | 'missing_structured_address_or_ibge'
  | 'multi_establishment_shared_inventory'
  | 'same_cnpj_root_distinct_establishments_shared_inventory'
  | 'multi_unit_single_cnpj_unverified'
  | 'operation_location_unverified'
  | 'stock_segregation_unverified'
  | 'authorized_parameters_missing'
  | 'tax_regime_out_of_v1_scope';

export type NfceEligibilityInput = {
  clinicUnitCount: number;
  distinctEmitterCnpjsInClinic: readonly string[];
  distinctEmitterIesInClinic: readonly string[];
  hasExplicitUnitEmitterLink: boolean;
  emitterUf: string | null;
  emitterTaxRegime: 'simples_me_epp' | 'simples_mei' | 'normal' | 'unknown';
  hasActiveIe: boolean;
  hasValidCscForEnvironment: boolean;
  hasStructuredAddressAndIbge: boolean;
  /** Comprovação formal de que a operação ocorre no mesmo estabelecimento fiscal do emitente. */
  operationLocationVerified: boolean;
  /** Comprovação formal de que o estoque comercializado pertence exclusivamente ao estabelecimento emitente. */
  stockSegregationProven: boolean;
  /** Quando há múltiplas unidades com 1 único CNPJ, exige confirmação formal de estabelecimento único. */
  singleLegalEstablishmentConfirmed: boolean;
  /** Parâmetros fiscais e perfis aprovados para o emitente. */
  authorizedParametersReady: boolean;
};

export type NfceEligibilityResult = {
  outcome: NfceEligibilityOutcome;
  reasons: readonly NfceEligibilityReasonCode[];
  suggestedPendingAction: FiscalPendingActionCode | null;
  nfseAllowedWithExplicitLink: boolean;
};

function normalizeDigits(raw: string): string {
  return raw.replace(/\D+/g, '');
}

function shareSameCnpjRootWithDistinctBranches(cnpjs: readonly string[]): boolean {
  const normalized = [...new Set(cnpjs.map(normalizeDigits).filter((d) => d.length === 14))];
  if (normalized.length <= 1) return false;
  const roots = new Set(normalized.map((d) => d.slice(0, 8)));
  return roots.size < normalized.length;
}

export function evaluateNfceEligibility(
  input: NfceEligibilityInput,
): NfceEligibilityResult {
  const blockingReasons: NfceEligibilityReasonCode[] = [];
  const reviewReasons: NfceEligibilityReasonCode[] = [];

  const uniqueCnpjs = [
    ...new Set(input.distinctEmitterCnpjsInClinic.map(normalizeDigits).filter(Boolean)),
  ];
  const uniqueIes = [
    ...new Set(input.distinctEmitterIesInClinic.map(normalizeDigits).filter(Boolean)),
  ];

  // Bloqueios rígidos
  if (!input.hasExplicitUnitEmitterLink) {
    blockingReasons.push('missing_unit_emitter_link');
  }

  if (input.emitterUf != null && input.emitterUf.trim().toUpperCase() !== 'SP') {
    blockingReasons.push('emitter_uf_not_sp');
  } else if (input.emitterUf == null) {
    reviewReasons.push('missing_structured_address_or_ibge');
  }

  if (input.emitterTaxRegime === 'normal') {
    blockingReasons.push('tax_regime_out_of_v1_scope');
  } else if (input.emitterTaxRegime === 'unknown') {
    reviewReasons.push('authorized_parameters_missing');
  }

  const hasMultipleEstablishments = uniqueCnpjs.length > 1 || uniqueIes.length > 1;
  if (hasMultipleEstablishments && !input.stockSegregationProven) {
    if (shareSameCnpjRootWithDistinctBranches(uniqueCnpjs)) {
      blockingReasons.push('same_cnpj_root_distinct_establishments_shared_inventory');
    } else {
      blockingReasons.push('multi_establishment_shared_inventory');
    }
  }

  if (!input.hasActiveIe || !input.hasValidCscForEnvironment) {
    reviewReasons.push('missing_ie_or_csc');
  }

  if (!input.hasStructuredAddressAndIbge) {
    reviewReasons.push('missing_structured_address_or_ibge');
  }

  // Múltiplas unidades com 1 único CNPJ: NUNCA automaticamente elegível
  if (
    input.clinicUnitCount > 1 &&
    !hasMultipleEstablishments &&
    !input.singleLegalEstablishmentConfirmed
  ) {
    reviewReasons.push('multi_unit_single_cnpj_unverified');
  }

  if (!input.operationLocationVerified) {
    reviewReasons.push('operation_location_unverified');
  }

  if (!input.stockSegregationProven && !hasMultipleEstablishments) {
    reviewReasons.push('stock_segregation_unverified');
  }

  if (!input.authorizedParametersReady) {
    reviewReasons.push('authorized_parameters_missing');
  }

  const nfseAllowedWithExplicitLink =
    input.hasExplicitUnitEmitterLink &&
    input.emitterUf?.trim().toUpperCase() === 'SP' &&
    input.emitterTaxRegime !== 'normal';

  if (blockingReasons.length > 0) {
    const suggestedPendingAction: FiscalPendingActionCode = blockingReasons.includes(
      'missing_unit_emitter_link',
    )
      ? 'missing_unit_emitter_link'
      : 'ineligible_nfce_multi_establishment';

    return {
      outcome: 'blocked',
      reasons: [...blockingReasons, ...reviewReasons],
      suggestedPendingAction,
      nfseAllowedWithExplicitLink,
    };
  }

  if (reviewReasons.length > 0) {
    return {
      outcome: 'requires_review',
      reasons: reviewReasons,
      suggestedPendingAction: 'ineligible_nfce_multi_establishment',
      nfseAllowedWithExplicitLink,
    };
  }

  return {
    outcome: 'eligible',
    reasons: [],
    suggestedPendingAction: null,
    nfseAllowedWithExplicitLink,
  };
}
