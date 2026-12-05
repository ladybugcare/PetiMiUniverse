/**
 * Contratos de identidade fiscal, cobertura tributável e prevenção de duplicidade (ADR-F02).
 *
 * A idempotência protege a obrigação fiscal REAL por item/evento tributável,
 * independentemente de a emissão ter sido solicitada pela comanda, pelo recebível,
 * por operação manual no painel ou por job assíncrono.
 *
 * Diferencia explicitamente:
 * - Obrigação fiscal (`FiscalObligationIdentity`)
 * - Cobertura por item/evento tributável (`TaxableCoverageKey`)
 * - Revisão do snapshot (`FiscalSnapshotRevision`)
 * - Identidade do documento (`FiscalDocumentIdentity`)
 * - Tentativa de transmissão (`FiscalTransmissionAttemptIdentity`)
 * - Eventos de correção (`FiscalCorrectionEventIdentity`)
 * - Substituições (`FiscalSubstitutionLink`)
 */

import type { FiscalEnvironment, FiscalModel } from './states.js';

export type FiscalRequestOrigin =
  | 'comanda_checkout'
  | 'receivable'
  | 'manual_panel'
  | 'background_job'
  | 'package_event';

export type FiscalOperationNature =
  | 'service_execution'
  | 'retail_sale'
  | 'package_purchase'
  | 'package_redemption';

export type TaxableItemKind =
  | 'comanda_item'
  | 'receivable_line'
  | 'package_purchase'
  | 'package_redemption';

export type TaxableCoverageKey = {
  clinicId: string;
  fiscalEmitterId: string;
  environment: FiscalEnvironment;
  model: FiscalModel;
  operationNature: FiscalOperationNature;
  taxableItemKind: TaxableItemKind;
  taxableItemId: string;
};

/**
 * Gera uma impressão digital canônica da cobertura fiscal.
 * Intencionalmente NÃO inclui `requestOrigin` nem `revisionNo`, garantindo que
 * qualquer caminho de solicitação (comanda, recebível, manual ou job) e qualquer
 * revisão converjam para exatamente a mesma chave de unicidade.
 */
export function buildTaxableCoverageFingerprint(key: TaxableCoverageKey): string {
  const parts = [
    key.clinicId.trim().toLowerCase(),
    key.fiscalEmitterId.trim().toLowerCase(),
    key.environment,
    key.model,
    key.operationNature,
    key.taxableItemKind,
    key.taxableItemId.trim().toLowerCase(),
  ];
  for (const p of parts) {
    if (!p) {
      throw new Error('Todos os componentes da chave de cobertura fiscal são obrigatórios');
    }
  }
  return parts.join(':');
}

export type LiveCoverageRecord = {
  coverageId: string;
  obligationId: string;
  snapshotRevisionNo: number;
  documentId: string | null;
  fingerprint: string;
  isLive: boolean;
  hasUnknownOutcome: boolean;
  requestOrigin: FiscalRequestOrigin;
};

export type DuplicateCoverageCheckResult =
  | { allowed: true }
  | {
      allowed: false;
      reason: 'duplicate_live_coverage_same_obligation' | 'duplicate_live_coverage_other_obligation' | 'blocked_by_unknown_outcome';
      conflictingRecord: LiveCoverageRecord;
    };

/**
 * Verifica se é seguro registrar uma nova cobertura fiscal para os itens solicitados.
 * Impede duplicidade tanto dentro da mesma obrigação (mesmo em `revisionNo` diferente!)
 * quanto entre obrigações distintas, e bloqueia estritamente quando existe resultado desconhecido.
 */
export function checkTaxableCoverageDuplicity(opts: {
  targetObligationId: string;
  requestedKeys: readonly TaxableCoverageKey[];
  existingRecords: readonly LiveCoverageRecord[];
}): DuplicateCoverageCheckResult {
  const existingLiveByFingerprint = new Map<string, LiveCoverageRecord>();
  for (const rec of opts.existingRecords) {
    if (!rec.isLive && !rec.hasUnknownOutcome) continue;
    existingLiveByFingerprint.set(rec.fingerprint, rec);
  }

  for (const key of opts.requestedKeys) {
    const fp = buildTaxableCoverageFingerprint(key);
    const conflict = existingLiveByFingerprint.get(fp);
    if (!conflict) continue;

    if (conflict.hasUnknownOutcome) {
      return {
        allowed: false,
        reason: 'blocked_by_unknown_outcome',
        conflictingRecord: conflict,
      };
    }
    if (conflict.obligationId === opts.targetObligationId) {
      return {
        allowed: false,
        reason: 'duplicate_live_coverage_same_obligation',
        conflictingRecord: conflict,
      };
    }
    return {
      allowed: false,
      reason: 'duplicate_live_coverage_other_obligation',
      conflictingRecord: conflict,
    };
  }

  return { allowed: true };
}

export type FiscalObligationIdentity = {
  obligationId: string;
  clinicId: string;
  unitId: string;
  fiscalEmitterId: string;
  environment: FiscalEnvironment;
  model: FiscalModel;
  operationNature: FiscalOperationNature;
  requestOrigin: FiscalRequestOrigin;
  coverageFingerprints: readonly string[];
};

export type FiscalSnapshotRevision = {
  snapshotId: string;
  obligationId: string;
  revisionNo: number;
  frozenAtIso: string;
  supersedesSnapshotId: string | null;
};

export type FiscalDocumentIdentity = {
  documentId: string;
  obligationId: string;
  snapshotId: string;
  fiscalEmitterId: string;
  environment: FiscalEnvironment;
  model: FiscalModel;
  serie: string;
  documentNumber: string;
  accessKey: string | null;
  dpsId45: string | null;
  dpsId42: string | null;
};

export type FiscalTransmissionAttemptIdentity = {
  attemptId: string;
  documentId: string;
  attemptNo: number;
  fencingToken: number;
  workerId: string;
};

export type FiscalCorrectionEventIdentity = {
  eventId: string;
  documentId: string;
  eventType: 'e101101' | 'e105102' | '110111' | '110112' | 'inutilizacao';
  sequenceNo: number;
  fencingToken: number;
};

export type FiscalSubstitutionLink = {
  replacedDocumentId: string;
  replacementDocumentId: string;
  eventId: string;
};
