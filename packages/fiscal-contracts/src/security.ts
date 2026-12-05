/**
 * Travas de segurança fail-closed de ambiente, endpoints governamentais e cofre de certificados.
 *
 * REGRAS INVIOLÁVEIS (DEV-FISCAL-001 / ADR-F01 / ADR-F03):
 * 1. `tpAmb = 1` (produção) é bloqueado em código nesta fase — alterar env vars
 *    NÃO pode habilitar emissão em produção.
 * 2. Emissão comercial de NF-e modelo 55 é bloqueada em código na V1 (DP-FISCAL-001).
 * 3. Endpoints governamentais de produção estão em denylist explícita.
 * 4. Infraestrutura de certificados é desacoplada do domínio fiscal para futura
 *    reutilização em assinatura veterinária, com isolamento estrito por finalidade.
 */

import type { FiscalEnvironment, FiscalModel } from './states.js';

/** Travas compiladas — não podem ser contornadas por variáveis de ambiente nesta fase. */
export const FISCAL_PRODUCTION_EMISSION_COMPILED_LOCK = true as const;
export const FISCAL_NFE55_COMMERCIAL_COMPILED_LOCK = true as const;

export const FISCAL_HOMOLOGATION_HOSTS_ALLOWLIST: readonly string[] = [
  'sefin.producaorestrita.nfse.gov.br',
  'adn.producaorestrita.nfse.gov.br',
  'homologacao.nfce.fazenda.sp.gov.br',
  'homologacao.nfe.fazenda.sp.gov.br',
  'sefaz-sim.invalid',
] as const;

export const FISCAL_PRODUCTION_HOSTS_DENYLIST: readonly string[] = [
  'sefin.nfse.gov.br',
  'adn.nfse.gov.br',
  'nfce.fazenda.sp.gov.br',
  'nfe.fazenda.sp.gov.br',
  'www.nfse.gov.br',
] as const;

export type FiscalTargetSecurityCheckInput = {
  tpAmb: 1 | 2;
  environment: FiscalEnvironment;
  model: FiscalModel;
  commercialOperation?: boolean;
  endpointHost?: string | null;
};

export type FiscalTargetSecurityCheckResult =
  | { allowed: true }
  | {
      allowed: false;
      code:
        | 'PRODUCTION_TP_AMB_BLOCKED'
        | 'PRODUCTION_ENVIRONMENT_BLOCKED'
        | 'PRODUCTION_HOST_BLOCKED'
        | 'HOST_NOT_IN_HOMOLOGATION_ALLOWLIST'
        | 'NFE55_COMMERCIAL_BLOCKED';
      message: string;
    };

export function checkNonProductionFiscalTarget(
  input: FiscalTargetSecurityCheckInput,
): FiscalTargetSecurityCheckResult {
  if (FISCAL_PRODUCTION_EMISSION_COMPILED_LOCK) {
    if (input.tpAmb === 1) {
      return {
        allowed: false,
        code: 'PRODUCTION_TP_AMB_BLOCKED',
        message: 'Emissão em produção (tpAmb=1) bloqueada incondicionalmente na fase de fundação.',
      };
    }
    if (input.environment === 'production') {
      return {
        allowed: false,
        code: 'PRODUCTION_ENVIRONMENT_BLOCKED',
        message: 'Ambiente fiscal de produção bloqueado incondicionalmente na fase de fundação.',
      };
    }
  }

  if (
    FISCAL_NFE55_COMMERCIAL_COMPILED_LOCK &&
    input.model === 'nfe' &&
    input.commercialOperation !== false
  ) {
    return {
      allowed: false,
      code: 'NFE55_COMMERCIAL_BLOCKED',
      message: 'NF-e modelo 55 está fora do escopo comercial da V1 (DP-FISCAL-001).',
    };
  }

  if (input.endpointHost != null) {
    const normalized = input.endpointHost.trim().toLowerCase();
    if (!normalized) {
      return {
        allowed: false,
        code: 'HOST_NOT_IN_HOMOLOGATION_ALLOWLIST',
        message: 'Host governamental vazio ou inválido.',
      };
    }
    if (FISCAL_PRODUCTION_HOSTS_DENYLIST.includes(normalized)) {
      return {
        allowed: false,
        code: 'PRODUCTION_HOST_BLOCKED',
        message: `Endpoint governamental de produção bloqueado: ${normalized}`,
      };
    }
    if (!FISCAL_HOMOLOGATION_HOSTS_ALLOWLIST.includes(normalized)) {
      return {
        allowed: false,
        code: 'HOST_NOT_IN_HOMOLOGATION_ALLOWLIST',
        message: `Endpoint fora da allowlist de homologação/simulação: ${normalized}`,
      };
    }
  }

  return { allowed: true };
}

/** Contratos do Cofre de Certificados desacoplado (ADR-F03) */
export const CERTIFICATE_OWNER_KINDS = [
  'fiscal_emitter',
  'veterinary_professional',
] as const;
export type CertificateOwnerKind = (typeof CERTIFICATE_OWNER_KINDS)[number];

export const CERTIFICATE_PURPOSES = [
  'fiscal_emission_homolog',
  'fiscal_emission_prod',
  'vet_document_signature',
] as const;
export type CertificatePurpose = (typeof CERTIFICATE_PURPOSES)[number];

export const CERTIFICATE_SECRET_TYPES = [
  'pfx',
  'pfx_password',
  'csc_token',
] as const;
export type CertificateSecretType = (typeof CERTIFICATE_SECRET_TYPES)[number];

export const CERTIFICATE_VAULT_STATUSES = [
  'pending_validation',
  'active',
  'expiring',
  'superseded',
  'revoked',
  'expired',
  'rejected',
  'logically_deleted',
] as const;
export type CertificateVaultStatus = (typeof CERTIFICATE_VAULT_STATUSES)[number];

const CERTIFICATE_TRANSITIONS: Record<
  CertificateVaultStatus,
  readonly CertificateVaultStatus[]
> = {
  pending_validation: ['active', 'rejected', 'logically_deleted'],
  active: ['expiring', 'superseded', 'revoked', 'expired', 'logically_deleted'],
  expiring: ['superseded', 'revoked', 'expired', 'logically_deleted'],
  superseded: ['logically_deleted'],
  revoked: ['logically_deleted'],
  expired: ['logically_deleted'],
  rejected: ['logically_deleted'],
  logically_deleted: [],
};

export function canTransitionCertificateStatus(
  from: CertificateVaultStatus,
  to: CertificateVaultStatus,
): boolean {
  return CERTIFICATE_TRANSITIONS[from].includes(to);
}

export type CertificateEnvelopeAadInput = {
  tenantId: string;
  ownerKind: CertificateOwnerKind;
  ownerId: string;
  purpose: CertificatePurpose;
  environment: FiscalEnvironment | 'clinical';
  secretType: CertificateSecretType;
  cryptoVersion: string;
};

/**
 * Constrói AAD canônico para AES-256-GCM vinculando tenant, titular, finalidade,
 * ambiente e tipo do segredo (ADR-F03).
 */
export function buildCertificateEnvelopeAad(input: CertificateEnvelopeAadInput): string {
  const fields = [
    input.cryptoVersion.trim(),
    input.tenantId.trim().toLowerCase(),
    input.ownerKind,
    input.ownerId.trim().toLowerCase(),
    input.purpose,
    input.environment,
    input.secretType,
  ];
  for (const f of fields) {
    if (!f || f.includes('|')) {
      throw new Error('Campo inválido na construção do AAD do cofre de certificados');
    }
  }
  return fields.join('|');
}

/**
 * Garante isolamento estrito entre finalidade/titular/ambiente no acesso ao cofre.
 * Certificados veterinários pessoais nunca podem ser usados em emissão fiscal e vice-versa.
 */
export function checkCertificatePurposeIsolation(opts: {
  storedOwnerKind: CertificateOwnerKind;
  storedPurpose: CertificatePurpose;
  storedEnvironment: FiscalEnvironment | 'clinical';
  requestedOwnerKind: CertificateOwnerKind;
  requestedPurpose: CertificatePurpose;
  requestedEnvironment: FiscalEnvironment | 'clinical';
}): { allowed: boolean; reason?: string } {
  if (
    FISCAL_PRODUCTION_EMISSION_COMPILED_LOCK &&
    (opts.requestedPurpose === 'fiscal_emission_prod' ||
      opts.requestedEnvironment === 'production')
  ) {
    return {
      allowed: false,
      reason: 'Uso de certificado em ambiente fiscal de produção está bloqueado nesta fase.',
    };
  }
  if (opts.storedOwnerKind !== opts.requestedOwnerKind) {
    return {
      allowed: false,
      reason: 'Divergência de tipo de titular do certificado (fiscal_emitter vs veterinary_professional).',
    };
  }
  if (opts.storedPurpose !== opts.requestedPurpose) {
    return {
      allowed: false,
      reason: 'Certificado não autorizado para a finalidade solicitada.',
    };
  }
  if (opts.storedEnvironment !== opts.requestedEnvironment) {
    return {
      allowed: false,
      reason: 'Isolamento de ambiente violado no acesso ao certificado.',
    };
  }
  return { allowed: true };
}
