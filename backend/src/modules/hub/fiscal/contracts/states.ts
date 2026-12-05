/**
 * Máquina de estados multidimensional do módulo Fiscal (DEV-FISCAL-001 / ADR-F02).
 *
 * Princípios invariantes:
 * 1. Nunca colapsar obrigação, status jurídico do documento, transmissão, eventos,
 *    artefatos (XML/PDF) e entrega ao cliente em um único campo de status.
 * 2. Falha na geração de PDF, storage ou entrega ao cliente JAMAIS reverte um
 *    documento `authorized` para `rejected` nem provoca nova emissão.
 * 3. Cancelamentos e substituições com resultado desconhecido (`cancel_unknown`,
 *    `substitute_unknown`) são estados explícitos que bloqueiam nova identidade fiscal.
 * 4. A proteção contra mutações destrutivas no Financeiro/Comanda é adquirida
 *    atomicamente na entrada de `snapshot_locking` (antes de congelar o snapshot).
 */

export type FiscalModel = 'nfse' | 'nfce' | 'nfe';
export type FiscalV1CommercialModel = 'nfse' | 'nfce';
export type FiscalEnvironment = 'homologation' | 'production';

/** 1. Estado da obrigação fiscal */
export const FISCAL_OBLIGATION_STATUSES = [
  'draft',
  'awaiting_classification',
  'pending_review',
  'snapshot_locking',
  'snapshot_frozen',
  'issuance_in_progress',
  'fulfilled',
  'partially_fulfilled',
  'externally_regularized',
  'cancelled',
  'superseded',
] as const;
export type FiscalObligationStatus = (typeof FISCAL_OBLIGATION_STATUSES)[number];

/** 2. Estado jurídico/fiscal do documento */
export const FISCAL_DOCUMENT_LEGAL_STATUSES = [
  'draft',
  'prepared',
  'authorized',
  'rejected',
  'denied',
  'contingency_issued',
  'cancelled',
  'substituted',
  'externally_validated',
] as const;
export type FiscalDocumentLegalStatus = (typeof FISCAL_DOCUMENT_LEGAL_STATUSES)[number];

/** 3. Estado do processamento e transmissão */
export const FISCAL_TRANSMISSION_STATUSES = [
  'not_started',
  'queued',
  'signing',
  'transmitting',
  'succeeded',
  'failed_transient',
  'failed_permanent',
  'unknown_outcome',
  'contingency_pending_sync',
] as const;
export type FiscalTransmissionStatus = (typeof FISCAL_TRANSMISSION_STATUSES)[number];

/** 4. Estado dos eventos fiscais (inclui cancelamento e substituição desconhecidos) */
export const FISCAL_EVENT_STATUSES = [
  'none',
  'cancel_queued',
  'cancel_transmitting',
  'cancel_unknown',
  'cancel_authorized',
  'cancel_rejected',
  'substitute_queued',
  'substitute_transmitting',
  'substitute_unknown',
  'substitute_authorized',
  'substitute_rejected',
  'inutilizacao_queued',
  'inutilizacao_authorized',
  'inutilizacao_rejected',
] as const;
export type FiscalEventStatus = (typeof FISCAL_EVENT_STATUSES)[number];

/** 5. Disponibilidade de artefatos XML e PDF */
export const FISCAL_ARTIFACT_STATUSES = ['unavailable', 'available', 'error'] as const;
export type FiscalArtifactStatus = (typeof FISCAL_ARTIFACT_STATUSES)[number];

export type FiscalArtifactAvailability = {
  signedXml: FiscalArtifactStatus;
  authorizedXml: FiscalArtifactStatus;
  auxPdf: FiscalArtifactStatus;
};

/** 6. Entrega do documento ao cliente/tomador */
export const FISCAL_CUSTOMER_DELIVERY_STATUSES = [
  'not_applicable',
  'pending',
  'sent',
  'failed',
  'skipped',
] as const;
export type FiscalCustomerDeliveryStatus =
  (typeof FISCAL_CUSTOMER_DELIVERY_STATUSES)[number];

/** Estado composto de uma unidade documental/obrigação fiscal */
export type FiscalLifecycleState = {
  obligationStatus: FiscalObligationStatus;
  legalStatus: FiscalDocumentLegalStatus;
  transmissionStatus: FiscalTransmissionStatus;
  eventStatus: FiscalEventStatus;
  artifacts: FiscalArtifactAvailability;
  customerDeliveryStatus: FiscalCustomerDeliveryStatus;
};

/** Estados de obrigação que exigem trava atômica contra mutações destrutivas (adquirida ANTES do snapshot). */
export const MUTATION_LOCKED_OBLIGATION_STATUSES: ReadonlySet<FiscalObligationStatus> =
  new Set<FiscalObligationStatus>([
    'snapshot_locking',
    'snapshot_frozen',
    'issuance_in_progress',
    'fulfilled',
    'partially_fulfilled',
    'externally_regularized',
  ]);

export const MUTATION_LOCKED_LEGAL_STATUSES: ReadonlySet<FiscalDocumentLegalStatus> =
  new Set<FiscalDocumentLegalStatus>([
    'prepared',
    'authorized',
    'contingency_issued',
    'externally_validated',
  ]);

export const MUTATION_LOCKED_TRANSMISSION_STATUSES: ReadonlySet<FiscalTransmissionStatus> =
  new Set<FiscalTransmissionStatus>([
    'queued',
    'signing',
    'transmitting',
    'unknown_outcome',
    'contingency_pending_sync',
  ]);

export const UNKNOWN_EVENT_STATUSES: ReadonlySet<FiscalEventStatus> =
  new Set<FiscalEventStatus>(['cancel_unknown', 'substitute_unknown']);

export const ACTIVE_EVENT_STATUSES: ReadonlySet<FiscalEventStatus> =
  new Set<FiscalEventStatus>([
    'cancel_queued',
    'cancel_transmitting',
    'cancel_unknown',
    'substitute_queued',
    'substitute_transmitting',
    'substitute_unknown',
    'inutilizacao_queued',
  ]);

const OBLIGATION_TRANSITIONS: Record<FiscalObligationStatus, readonly FiscalObligationStatus[]> = {
  draft: ['awaiting_classification', 'pending_review', 'snapshot_locking', 'cancelled'],
  awaiting_classification: ['pending_review', 'snapshot_locking', 'cancelled'],
  pending_review: ['snapshot_locking', 'externally_regularized', 'cancelled', 'superseded'],
  snapshot_locking: ['snapshot_frozen', 'pending_review', 'cancelled'],
  snapshot_frozen: ['issuance_in_progress', 'superseded', 'cancelled'],
  issuance_in_progress: ['fulfilled', 'partially_fulfilled', 'pending_review', 'superseded'],
  fulfilled: ['superseded', 'cancelled'],
  partially_fulfilled: ['fulfilled', 'pending_review', 'externally_regularized', 'superseded'],
  externally_regularized: ['superseded'],
  cancelled: [],
  superseded: [],
};

const LEGAL_TRANSITIONS: Record<FiscalDocumentLegalStatus, readonly FiscalDocumentLegalStatus[]> = {
  draft: ['prepared', 'rejected'],
  prepared: ['authorized', 'rejected', 'denied', 'contingency_issued'],
  authorized: ['cancelled', 'substituted'],
  rejected: [],
  denied: [],
  contingency_issued: ['authorized', 'rejected', 'cancelled', 'substituted'],
  cancelled: [],
  substituted: [],
  externally_validated: [],
};

const TRANSMISSION_TRANSITIONS: Record<
  FiscalTransmissionStatus,
  readonly FiscalTransmissionStatus[]
> = {
  not_started: ['queued', 'signing'],
  queued: ['signing', 'failed_transient', 'failed_permanent'],
  signing: ['transmitting', 'failed_transient', 'failed_permanent'],
  transmitting: [
    'succeeded',
    'failed_transient',
    'failed_permanent',
    'unknown_outcome',
    'contingency_pending_sync',
  ],
  succeeded: [],
  failed_transient: ['queued', 'signing', 'failed_permanent'],
  failed_permanent: [],
  unknown_outcome: ['succeeded', 'failed_permanent', 'queued'],
  contingency_pending_sync: ['transmitting', 'succeeded', 'failed_permanent', 'unknown_outcome'],
};

const EVENT_TRANSITIONS: Record<FiscalEventStatus, readonly FiscalEventStatus[]> = {
  none: ['cancel_queued', 'substitute_queued', 'inutilizacao_queued'],
  cancel_queued: ['cancel_transmitting', 'cancel_rejected'],
  cancel_transmitting: ['cancel_authorized', 'cancel_rejected', 'cancel_unknown'],
  cancel_unknown: ['cancel_authorized', 'cancel_rejected', 'cancel_queued'],
  cancel_authorized: [],
  cancel_rejected: ['cancel_queued', 'none'],
  substitute_queued: ['substitute_transmitting', 'substitute_rejected'],
  substitute_transmitting: ['substitute_authorized', 'substitute_rejected', 'substitute_unknown'],
  substitute_unknown: ['substitute_authorized', 'substitute_rejected', 'substitute_queued'],
  substitute_authorized: [],
  substitute_rejected: ['substitute_queued', 'none'],
  inutilizacao_queued: ['inutilizacao_authorized', 'inutilizacao_rejected'],
  inutilizacao_authorized: [],
  inutilizacao_rejected: ['inutilizacao_queued', 'none'],
};

export function canTransitionObligationStatus(
  from: FiscalObligationStatus,
  to: FiscalObligationStatus,
): boolean {
  return OBLIGATION_TRANSITIONS[from].includes(to);
}

export function canTransitionLegalStatus(
  from: FiscalDocumentLegalStatus,
  to: FiscalDocumentLegalStatus,
): boolean {
  return LEGAL_TRANSITIONS[from].includes(to);
}

export function canTransitionTransmissionStatus(
  from: FiscalTransmissionStatus,
  to: FiscalTransmissionStatus,
): boolean {
  return TRANSMISSION_TRANSITIONS[from].includes(to);
}

export function canTransitionEventStatus(
  from: FiscalEventStatus,
  to: FiscalEventStatus,
): boolean {
  return EVENT_TRANSITIONS[from].includes(to);
}

/**
 * Retorna true quando as linhas/descontos de origem devem estar protegidos
 * contra mutação destrutiva. A trava entra em vigor já em `snapshot_locking`,
 * antes mesmo do congelamento do snapshot e antes de `signing`/`transmitting`.
 */
export function requiresMutationLock(state: FiscalLifecycleState): boolean {
  if (MUTATION_LOCKED_OBLIGATION_STATUSES.has(state.obligationStatus)) return true;
  if (MUTATION_LOCKED_LEGAL_STATUSES.has(state.legalStatus)) return true;
  if (MUTATION_LOCKED_TRANSMISSION_STATUSES.has(state.transmissionStatus)) return true;
  if (ACTIVE_EVENT_STATUSES.has(state.eventStatus)) return true;
  return false;
}

/**
 * Indica se o estado representa resultado desconhecido (emissão, cancelamento ou substituição).
 * Em qualquer resultado desconhecido é PROIBIDO criar nova identidade fiscal.
 */
export function hasUnknownFiscalOutcome(state: FiscalLifecycleState): boolean {
  return (
    state.transmissionStatus === 'unknown_outcome' ||
    UNKNOWN_EVENT_STATUSES.has(state.eventStatus)
  );
}

/**
 * Determina se é permitido abrir uma nova identidade fiscal (`nDPS`/`nNF`) para a obrigação.
 * Bloqueia se houver resultado desconhecido, documento autorizado/em contingência vivo
 * ou evento pendente/desconhecido.
 */
export function canCreateNewDocumentIdentity(state: FiscalLifecycleState): {
  allowed: boolean;
  reason?: string;
} {
  if (hasUnknownFiscalOutcome(state)) {
    return {
      allowed: false,
      reason:
        'Resultado desconhecido ativo (emissão, cancelamento ou substituição): proibido gerar nova identidade fiscal até reconciliação oficial.',
    };
  }
  if (ACTIVE_EVENT_STATUSES.has(state.eventStatus)) {
    return {
      allowed: false,
      reason: 'Evento fiscal em andamento: aguarde o desfecho antes de criar nova identidade.',
    };
  }
  if (
    state.legalStatus === 'authorized' ||
    state.legalStatus === 'contingency_issued' ||
    state.legalStatus === 'externally_validated' ||
    state.legalStatus === 'prepared'
  ) {
    return {
      allowed: false,
      reason: `Documento no estado jurídico '${state.legalStatus}' impede criação de nova identidade fiscal.`,
    };
  }
  if (
    state.transmissionStatus === 'queued' ||
    state.transmissionStatus === 'signing' ||
    state.transmissionStatus === 'transmitting' ||
    state.transmissionStatus === 'contingency_pending_sync'
  ) {
    return {
      allowed: false,
      reason: `Transmissão ativa ('${state.transmissionStatus}') impede nova identidade fiscal.`,
    };
  }
  return { allowed: true };
}

export type ArtifactOrDeliveryFailure =
  | { kind: 'aux_pdf_generation_failed' }
  | { kind: 'authorized_xml_storage_failed' }
  | { kind: 'signed_xml_storage_failed' }
  | { kind: 'customer_delivery_failed' };

/**
 * Aplica falha de geração de PDF, armazenamento ou entrega ao cliente.
 * INVARIANTE: jamais altera `legalStatus`, `obligationStatus`, `transmissionStatus` ou `eventStatus`.
 */
export function applyArtifactOrDeliveryFailure(
  state: FiscalLifecycleState,
  failure: ArtifactOrDeliveryFailure,
): FiscalLifecycleState {
  if (failure.kind === 'aux_pdf_generation_failed') {
    return {
      ...state,
      artifacts: { ...state.artifacts, auxPdf: 'error' },
    };
  }
  if (failure.kind === 'authorized_xml_storage_failed') {
    return {
      ...state,
      artifacts: { ...state.artifacts, authorizedXml: 'error' },
    };
  }
  if (failure.kind === 'signed_xml_storage_failed') {
    return {
      ...state,
      artifacts: { ...state.artifacts, signedXml: 'error' },
    };
  }
  return {
    ...state,
    customerDeliveryStatus: 'failed',
  };
}

/** 4 estados independentes de devolução/ajuste (DP-FISCAL-001 §7.1). */
export const PHYSICAL_RETURN_STATUSES = ['none', 'partial', 'full', 'unsellable'] as const;
export type PhysicalReturnStatus = (typeof PHYSICAL_RETURN_STATUSES)[number];

export const STOCK_MOVEMENT_RETURN_STATUSES = [
  'not_applicable',
  'pending_entry',
  'restocked',
  'discarded_unsellable',
] as const;
export type StockMovementReturnStatus = (typeof STOCK_MOVEMENT_RETURN_STATUSES)[number];

export const FINANCIAL_REFUND_STATUSES = [
  'none',
  'pending_refund',
  'partial_refund',
  'full_refund',
  'credit_granted',
] as const;
export type FinancialRefundStatus = (typeof FINANCIAL_REFUND_STATUSES)[number];

export const FISCAL_REGULARIZATION_STATUSES = [
  'not_required',
  'pending_external_doc',
  'external_key_recorded',
  'validation_failed',
  'regularized_verified',
  'resolved_accountant_guidance',
] as const;
export type FiscalRegularizationStatus = (typeof FISCAL_REGULARIZATION_STATUSES)[number];

/** Códigos canônicos de pendências fiscais (`fiscal_pending_actions`). */
export const FISCAL_PENDING_ACTION_CODES = [
  'missing_fiscal_profile',
  'ambiguous_item_classification',
  'unapproved_accounting_rule',
  'missing_unit_emitter_link',
  'ineligible_nfce_multi_establishment',
  'ineligible_nfce_recipient',
  'nfce_reissue_required',
  'nfse_reissue_required',
  'return_requires_external_nfe',
  'sale_requires_external_nfe',
  'refund_without_fiscal_treatment',
  'unknown_emission_outcome',
  'unknown_event_outcome',
  'contingency_rejected_after_sync',
  'post_billing_divergence_detected',
  'certificate_expiring_or_revoked',
] as const;
export type FiscalPendingActionCode = (typeof FISCAL_PENDING_ACTION_CODES)[number];
