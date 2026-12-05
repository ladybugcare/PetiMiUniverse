/**
 * Classificador fiscal de itens de comanda/recebível (G-02, G-05, G-09, G-11).
 *
 * Regras invioláveis:
 * 1. Nunca classificar exclusivamente por `itemKind`.
 * 2. Considerar `(itemKind, originType, operationalContext, fiscalProfile, accountingRuleApproval)`.
 * 3. Quando a classificação for ambígua, incompleta ou depender de regra tributária
 *    ainda não aprovada pelo parecer contábil, gerar `pending_action` em vez de assumir
 *    enquadramento definitivo ou atribuir códigos tributários fictícios.
 */

import type { FiscalPendingActionCode, FiscalV1CommercialModel } from './states.js';

export type HubItemKind = 'service' | 'product' | 'fee';

export type FiscalOperationalContext =
  | 'service_execution'
  | 'retail_sale'
  | 'clinical_consumption'
  | 'package_purchase'
  | 'package_redemption'
  | 'fee_charge';

export type AccountingRuleApprovalStatus =
  | 'approved'
  | 'pending_accountant_approval';

export type FiscalTaxProfileSummary = {
  profileId: string;
  profileVersionId: string;
  profileKind: 'service' | 'product' | 'clinical_consumption' | 'fee';
  targetModel: FiscalV1CommercialModel | 'external_nfe55';
  approvalStatus: AccountingRuleApprovalStatus;
  /** Código tributário principal só existe quando explicitamente configurado e aprovado. */
  hasValidTaxCodes: boolean;
};

export type FiscalRecipientEligibility = {
  kind: 'unidentified_consumer' | 'individual_cpf' | 'company_non_contributor' | 'company_icms_contributor';
  uf: string | null;
  requestsNfe55: boolean;
};

export type FiscalItemClassificationInput = {
  itemId: string;
  itemKind: HubItemKind;
  originType: string | null;
  operationalContext: FiscalOperationalContext;
  /** Origem de baixa de estoque quando conhecida (ex.: `encounter_out` vs `sale_out`). */
  stockMovementKind?: 'sale_out' | 'encounter_out' | 'none' | null;
  fiscalProfile: FiscalTaxProfileSummary | null;
  /** Status de aprovação contábil para regras específicas (ex.: Q9 consumo clínico, Q11 pacotes). */
  contextRuleApproval: AccountingRuleApprovalStatus;
  recipient?: FiscalRecipientEligibility | null;
};

export type FiscalItemClassificationResult =
  | {
      outcome: 'classified';
      targetModel: FiscalV1CommercialModel;
      profileVersionId: string;
      ruleApprovalStatus: 'approved';
    }
  | {
      outcome: 'pending_action';
      pendingActionCode: FiscalPendingActionCode;
      ruleApprovalStatus: AccountingRuleApprovalStatus;
      reason: string;
    };

const CLINICAL_CONSUMPTION_ORIGINS = new Set([
  'vaccination',
  'deworming',
  'medication_product',
  'clinical_consumption',
]);

export function isClinicalConsumptionItem(input: {
  originType: string | null;
  operationalContext: FiscalOperationalContext;
  stockMovementKind?: 'sale_out' | 'encounter_out' | 'none' | null;
}): boolean {
  if (input.operationalContext === 'clinical_consumption') return true;
  if (input.stockMovementKind === 'encounter_out') return true;
  if (input.originType && CLINICAL_CONSUMPTION_ORIGINS.has(input.originType)) return true;
  return false;
}

export function classifyFiscalItem(
  input: FiscalItemClassificationInput,
): FiscalItemClassificationResult {
  // 1. Regra de contexto ainda pendente de parecer contábil → nunca assumir definitiva
  if (input.contextRuleApproval !== 'approved') {
    return {
      outcome: 'pending_action',
      pendingActionCode: 'unapproved_accounting_rule',
      ruleApprovalStatus: 'pending_accountant_approval',
      reason: `Regra contábil para o contexto operacional '${input.operationalContext}' ainda não foi aprovada pelo contador.`,
    };
  }

  // 2. Perfil fiscal ausente ou sem códigos válidos → pendência (nunca código fictício)
  if (!input.fiscalProfile || !input.fiscalProfile.hasValidTaxCodes) {
    return {
      outcome: 'pending_action',
      pendingActionCode: 'missing_fiscal_profile',
      ruleApprovalStatus: input.fiscalProfile?.approvalStatus ?? 'pending_accountant_approval',
      reason: 'Item sem perfil fiscal versionado completo e válido para o emitente.',
    };
  }

  if (input.fiscalProfile.approvalStatus !== 'approved') {
    return {
      outcome: 'pending_action',
      pendingActionCode: 'unapproved_accounting_rule',
      ruleApprovalStatus: 'pending_accountant_approval',
      reason: 'Versão do perfil fiscal ainda não aprovada pelo responsável/contador.',
    };
  }

  // 3. Conflito semântico entre item_kind='product' e consumo clínico (G-05)
  const isClinical = isClinicalConsumptionItem(input);
  if (isClinical && input.fiscalProfile.targetModel === 'nfce') {
    return {
      outcome: 'pending_action',
      pendingActionCode: 'ambiguous_item_classification',
      ruleApprovalStatus: 'approved',
      reason:
        'Item com origem de consumo clínico (encounter_out) vinculado a perfil de NFC-e: requer revisão para evitar tributação indevida como mercadoria de balcão.',
    };
  }

  // 4. Taxa (`fee`) sem perfil explicitamente de taxa ou serviço compatível
  if (input.itemKind === 'fee' && input.fiscalProfile.profileKind !== 'fee') {
    return {
      outcome: 'pending_action',
      pendingActionCode: 'ambiguous_item_classification',
      ruleApprovalStatus: 'approved',
      reason:
        'Item do tipo fee exige perfil fiscal específico de taxa aprovado para o contexto operacional.',
    };
  }

  // 5. Operação exige NF-e 55 externa na V1
  if (input.fiscalProfile.targetModel === 'external_nfe55') {
    return {
      outcome: 'pending_action',
      pendingActionCode: 'sale_requires_external_nfe',
      ruleApprovalStatus: 'approved',
      reason: 'Perfil fiscal exige NF-e modelo 55 (fora do escopo comercial da V1; seguir POP-03/04).',
    };
  }

  // 6. Elegibilidade do destinatário para NFC-e (G-09)
  if (input.fiscalProfile.targetModel === 'nfce' && input.recipient) {
    if (
      input.recipient.kind === 'company_icms_contributor' ||
      input.recipient.requestsNfe55 ||
      (input.recipient.uf != null && input.recipient.uf.trim().toUpperCase() !== 'SP')
    ) {
      return {
        outcome: 'pending_action',
        pendingActionCode: 'ineligible_nfce_recipient',
        ruleApprovalStatus: 'approved',
        reason:
          'Destinatário ou operação interestadual inelegível à NFC-e em SP; requer emissão externa de NF-e 55 (POP-03/04).',
      };
    }
  }

  return {
    outcome: 'classified',
    targetModel: input.fiscalProfile.targetModel,
    profileVersionId: input.fiscalProfile.profileVersionId,
    ruleApprovalStatus: 'approved',
  };
}
