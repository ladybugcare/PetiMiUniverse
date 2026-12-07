/**
 * Contratos comerciais do Fiscal como add-on (ADR-F06).
 *
 * Nesta fase: apenas shapes tipados. Enforcement de franquia/cobrança = disabled.
 * Quatro controles independentes: feature flag · entitlement · RBAC · autorização governamental.
 * Contratação do add-on NUNCA libera tpAmb=1 sozinha.
 */

/** Origem do grant comercial (sem preços nesta fase). */
export type FiscalCommercialSource = 'addon' | 'plan_included' | 'internal_dev';

/**
 * Franquia mensal de documentos.
 * `null` = unlimited / not enforced (estado atual até GO comercial).
 */
export type FiscalMonthlyDocumentAllowance = number | null;

export type FiscalEmitterEntitlement = {
  fiscalEmitterId: string;
  /** Quando false, o emitente não pode emitir mesmo com grant de clínica. */
  enabled: boolean;
  monthlyDocumentAllowance: FiscalMonthlyDocumentAllowance;
};

export type FiscalCommercialGrant = {
  clinicId: string;
  source: FiscalCommercialSource;
  /** Grant no nível da clínica (add-on ou incluso no plano). */
  clinicEnabled: boolean;
  monthlyDocumentAllowance: FiscalMonthlyDocumentAllowance;
  /** Entitlements opcionais por emitente (múltiplos CNPJs). */
  emitters: readonly FiscalEmitterEntitlement[];
};

export type FiscalUsageCounters = {
  clinicId: string;
  /** Competência YYYY-MM (UTC ou fuso da clínica — a definir no enforcement futuro). */
  periodYm: string;
  documentsIssuedClinic: number;
  byEmitter: Readonly<Record<string, number>>;
};

export type FiscalCommercialEnforcement = 'disabled' | 'soft' | 'hard';

export type FiscalCommercialStatus = {
  /** Modelo preparado para add-on; sem checkout nesta fase. */
  model: 'addon_ready';
  enforcement: FiscalCommercialEnforcement;
  /**
   * Grant efetivo. Em development/staging usa `internal_dev` e passa sem quota.
   * Ausência de grant comercial real NÃO deve ser confundida com liberação de produção.
   */
  grant: FiscalCommercialGrant | null;
  usage: FiscalUsageCounters | null;
  /** Sempre false enquanto Gate 0 / GP não liberarem. */
  productionUnlockedByAddon: false;
};

/** Grant de desenvolvimento: passa entitlement comercial sem quota. */
export function createInternalDevCommercialGrant(clinicId: string): FiscalCommercialGrant {
  return {
    clinicId,
    source: 'internal_dev',
    clinicEnabled: true,
    monthlyDocumentAllowance: null,
    emitters: [],
  };
}

/**
 * Avalia entitlement comercial de forma fail-closed quando enforcement ≠ disabled.
 * Com enforcement disabled (fase atual), sempre allow — sem liberar produção.
 */
export function evaluateFiscalCommercialAccess(opts: {
  grant: FiscalCommercialGrant | null;
  enforcement: FiscalCommercialEnforcement;
  fiscalEmitterId?: string | null;
}): {
  allowed: boolean;
  reason: string | null;
  productionUnlockedByAddon: false;
} {
  const productionUnlockedByAddon = false as const;

  if (opts.enforcement === 'disabled') {
    return { allowed: true, reason: null, productionUnlockedByAddon };
  }

  const grant = opts.grant;
  if (!grant || !grant.clinicEnabled) {
    return {
      allowed: false,
      reason: 'COMMERCIAL_GRANT_MISSING',
      productionUnlockedByAddon,
    };
  }

  if (opts.fiscalEmitterId) {
    const emitter = grant.emitters.find((e) => e.fiscalEmitterId === opts.fiscalEmitterId);
    if (emitter && !emitter.enabled) {
      return {
        allowed: false,
        reason: 'EMITTER_ENTITLEMENT_DISABLED',
        productionUnlockedByAddon,
      };
    }
  }

  return { allowed: true, reason: null, productionUnlockedByAddon };
}

export function buildDisabledCommercialStatus(
  clinicId: string | null,
): FiscalCommercialStatus {
  return {
    model: 'addon_ready',
    enforcement: 'disabled',
    grant: clinicId ? createInternalDevCommercialGrant(clinicId) : null,
    usage: null,
    productionUnlockedByAddon: false,
  };
}
