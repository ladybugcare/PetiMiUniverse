/**
 * Avaliação fail-closed da feature flag e travas de ambiente do módulo Fiscal (DEV-FISCAL-001 / ADR-F01).
 *
 * REGRAS INVIOLÁVEIS:
 * - Independente de `clinic_hub_subscriptions` (`is_beta` NUNCA habilita o Fiscal).
 * - Independente de RBAC (`CADMIN` ou wildcards NUNCA contornam esta camada).
 * - Bloqueio incondicional de produção (`tpAmb=1`) em código nesta fase:
 *   nenhuma variável de ambiente pode liberar produção ou NF-e 55 comercial.
 * - Qualquer configuração ausente, inválida ou contraditória falha FECHADA (`enabled: false`).
 */

import {
  FISCAL_NFE55_COMMERCIAL_COMPILED_LOCK,
  FISCAL_PRODUCTION_EMISSION_COMPILED_LOCK,
} from './contracts/security';

export type FiscalFeatureDenyReason =
  | 'PRODUCTION_EMISSION_COMPILED_LOCK'
  | 'NFE55_COMMERCIAL_COMPILED_LOCK'
  | 'DEPLOYMENT_ENV_BLOCKED'
  | 'DEPLOYMENT_ENV_INVALID'
  | 'CONFIG_CONTRADICTION'
  | 'FLAG_DISABLED'
  | 'FLAG_INVALID'
  | 'ALLOWLIST_EMPTY'
  | 'ALLOWLIST_WILDCARD_FORBIDDEN'
  | 'ALLOWLIST_INVALID'
  | 'CLINIC_ID_INVALID'
  | 'CLINIC_NOT_ALLOWLISTED';

export type FiscalFeatureAccessResult = {
  enabled: boolean;
  denyReason: FiscalFeatureDenyReason | null;
  deploymentEnv: string | null;
  fiscalEnvironment: 'homologation' | 'disabled';
  tpAmb: 2 | null;
  gate0Status: 'closed';
  productionEmissionBlocked: true;
  transmissionEnabled: false;
  nfe55CommercialEnabled: false;
};

export type FiscalSessionFeaturePayload = {
  enabled: boolean;
  environment: 'homologation' | 'disabled';
  gate0_status: 'closed';
  production_emission_blocked: true;
  transmission_enabled: false;
  nfe55_commercial_enabled: false;
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_DEPLOYMENT_ENVS = new Set(['development', 'test', 'staging']);
const BLOCKED_PRODUCTION_ENVS = new Set(['production', 'prod']);

function deny(
  denyReason: FiscalFeatureDenyReason,
  deploymentEnv: string | null = null,
): FiscalFeatureAccessResult {
  return {
    enabled: false,
    denyReason,
    deploymentEnv,
    fiscalEnvironment: 'disabled',
    tpAmb: null,
    gate0Status: 'closed',
    productionEmissionBlocked: true,
    transmissionEnabled: false,
    nfe55CommercialEnabled: false,
  };
}

function normalizeEnvToken(raw: string | undefined): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim().toLowerCase();
  return trimmed === '' ? null : trimmed;
}

function attemptsToEnableForbiddenSetting(raw: string | undefined): boolean {
  const token = normalizeEnvToken(raw);
  if (!token) return false;
  return token !== 'false' && token !== '0' && token !== 'no' && token !== 'off' && token !== 'disabled';
}

/**
 * Avalia de forma estritamente fail-closed se a fundação fiscal (homologação/leitura)
 * está habilitada para `clinicId`.
 */
export function evaluateFiscalFeatureAccess(
  clinicId: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): FiscalFeatureAccessResult {
  // 1. Trava compilada de produção e NF-e 55 comercial: rejeita qualquer tentativa de override por env
  if (FISCAL_PRODUCTION_EMISSION_COMPILED_LOCK) {
    const prodOverrideAttempt =
      attemptsToEnableForbiddenSetting(env.HUB_FISCAL_ALLOW_PRODUCTION) ||
      attemptsToEnableForbiddenSetting(env.HUB_FISCAL_PROD_ENABLED) ||
      attemptsToEnableForbiddenSetting(env.HUB_FISCAL_PRODUCTION_EMISSION_ENABLED) ||
      normalizeEnvToken(env.HUB_FISCAL_TP_AMB) === '1' ||
      normalizeEnvToken(env.HUB_FISCAL_ENVIRONMENT) === 'production' ||
      normalizeEnvToken(env.HUB_FISCAL_ENVIRONMENT) === 'prod';

    if (prodOverrideAttempt) {
      return deny('PRODUCTION_EMISSION_COMPILED_LOCK');
    }
  }

  if (FISCAL_NFE55_COMMERCIAL_COMPILED_LOCK) {
    if (attemptsToEnableForbiddenSetting(env.HUB_FISCAL_NFE55_COMMERCIAL_ENABLED)) {
      return deny('NFE55_COMMERCIAL_COMPILED_LOCK');
    }
  }

  // 2. Ambiente de deployment autorizado — verifica contradições entre múltiplas variáveis
  const nodeEnv = normalizeEnvToken(env.NODE_ENV);
  const railwayEnv = normalizeEnvToken(env.RAILWAY_ENVIRONMENT_NAME);
  const explicitFiscalDeployEnv = normalizeEnvToken(env.HUB_FISCAL_DEPLOYMENT_ENV);

  const envSources = [nodeEnv, railwayEnv, explicitFiscalDeployEnv].filter(
    (v): v is string => v !== null,
  );

  // Se QUALQUER indicador apontar produção, bloqueio imediato (inclusive contradição)
  if (envSources.some((v) => BLOCKED_PRODUCTION_ENVS.has(v))) {
    const hasNonProdContradiction = envSources.some((v) => ALLOWED_DEPLOYMENT_ENVS.has(v));
    return deny(
      hasNonProdContradiction ? 'CONFIG_CONTRADICTION' : 'DEPLOYMENT_ENV_BLOCKED',
      'production',
    );
  }

  // Contradição entre HUB_FISCAL_DEPLOYMENT_ENV e RAILWAY_ENVIRONMENT_NAME (ex.: dev vs staging)
  if (
    explicitFiscalDeployEnv &&
    railwayEnv &&
    explicitFiscalDeployEnv !== railwayEnv
  ) {
    return deny('CONFIG_CONTRADICTION', explicitFiscalDeployEnv);
  }

  const effectiveEnv = explicitFiscalDeployEnv ?? railwayEnv ?? nodeEnv;
  if (!effectiveEnv || !ALLOWED_DEPLOYMENT_ENVS.has(effectiveEnv)) {
    return deny('DEPLOYMENT_ENV_INVALID', effectiveEnv);
  }

  // 3. Feature flag desligada por padrão — exige exatamente 'true'
  const rawFlag = env.HUB_FISCAL_ENABLED;
  if (rawFlag === undefined || rawFlag === '' || rawFlag === 'false') {
    return deny('FLAG_DISABLED', effectiveEnv);
  }
  if (rawFlag !== 'true') {
    return deny('FLAG_INVALID', effectiveEnv);
  }

  // 4. Allowlist explícita sem wildcard e sem itens inválidos
  const rawAllowlist = env.HUB_FISCAL_ALLOWED_CLINIC_IDS;
  if (rawAllowlist == null || rawAllowlist.trim() === '') {
    return deny('ALLOWLIST_EMPTY', effectiveEnv);
  }

  const entries = rawAllowlist.split(',').map((s) => s.trim());
  if (entries.length === 0 || entries.some((e) => e === '')) {
    return deny('ALLOWLIST_INVALID', effectiveEnv);
  }

  const allowedSet = new Set<string>();
  for (const entry of entries) {
    const lower = entry.toLowerCase();
    if (lower === '*' || lower === 'all' || lower.includes('*')) {
      return deny('ALLOWLIST_WILDCARD_FORBIDDEN', effectiveEnv);
    }
    if (!UUID_REGEX.test(lower)) {
      return deny('ALLOWLIST_INVALID', effectiveEnv);
    }
    allowedSet.add(lower);
  }

  // 5. Validação do clinicId alvo
  if (!clinicId || !UUID_REGEX.test(clinicId.trim())) {
    return deny('CLINIC_ID_INVALID', effectiveEnv);
  }
  const normalizedClinicId = clinicId.trim().toLowerCase();
  if (!allowedSet.has(normalizedClinicId)) {
    return deny('CLINIC_NOT_ALLOWLISTED', effectiveEnv);
  }

  return {
    enabled: true,
    denyReason: null,
    deploymentEnv: effectiveEnv,
    fiscalEnvironment: 'homologation',
    tpAmb: 2,
    gate0Status: 'closed',
    productionEmissionBlocked: true,
    transmissionEnabled: false,
    nfe55CommercialEnabled: false,
  };
}

export function buildSessionFiscalFeaturePayload(
  clinicId: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): FiscalSessionFeaturePayload {
  const decision = evaluateFiscalFeatureAccess(clinicId, env);
  return {
    enabled: decision.enabled,
    environment: decision.fiscalEnvironment,
    gate0_status: 'closed',
    production_emission_blocked: true,
    transmission_enabled: false,
    nfe55_commercial_enabled: false,
  };
}
