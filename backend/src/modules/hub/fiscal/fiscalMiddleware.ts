/**
 * Middlewares de segurança fail-closed para o módulo Fiscal (DEV-FISCAL-001 / ADR-F01).
 *
 * Ordem de validação em TODA requisição `/api/hub/fiscal/*`:
 * 1. Usuário autenticado (`req.user.id`).
 * 2. `clinic_id` UUID obrigatório.
 * 3. Feature flag + ambiente autorizado + allowlist sem wildcard + trava de produção
 *    (bloqueia inclusive `CADMIN` e `is_beta`).
 * 4. Membership ativo na clínica (`clinic_users.status = 'active'`).
 * 5. Permissão explícita `hub.fiscal.*` SEM bypass por wildcard.
 * 6. Validação de escopo de unidade (`unit_id` pertence à clínica e ao escopo do usuário;
 *    zero fallback silencioso para `units.is_main`).
 * 7. Vínculo explícito unidade → emitente quando exigido pela operação.
 */

import type { NextFunction, Request, Response } from 'express';
import { supabaseAdmin } from '../../../config/supabase';
import { PERMISSIONS, type Role } from '../../../utils/permissions';
import {
  permissionsFromOperationalAreas,
  sanitizeOperationalAreas,
} from '../../../utils/operationalAreas';
import { loadClinicUserMembership, type ClinicUserMembership } from '../hubReportUnitScope';
import { assertUnitInClinic } from '../hubTenantAsserts';
import {
  isNonWildcardFiscalPermission,
  type HubFiscalPermission,
} from './contracts/permissions';
import {
  evaluateFiscalFeatureAccess,
  type FiscalFeatureAccessResult,
} from './fiscalFeatureFlag';

/** Vínculo vigente unidade → emitente (sem fallback para clinics.cnpj / unidade principal). */
async function hasExplicitUnitEmitterLinkDb(clinicId: string, unitId: string): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from('fiscal_unit_emitters')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('unit_id', unitId)
    .lte('effective_from', nowIso)
    .or(`effective_until.is.null,effective_until.gt.${nowIso}`)
    .limit(1);
  if (error) {
    console.error('[fiscalMiddleware] hasExplicitUnitEmitterLink', error.message);
    return false;
  }
  return (data?.length ?? 0) > 0;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FiscalRequestContext = {
  userId: string;
  clinicId: string;
  role: string;
  operationalAreas: string[];
  /** null apenas quando usuário tem `unit.view.all` e `unit_id` não foi exigido na rota. */
  scopedUnitId: string | null;
  canViewAllUnits: boolean;
  feature: FiscalFeatureAccessResult;
};

declare global {
  namespace Express {
    interface Request {
      fiscalContext?: FiscalRequestContext;
    }
  }
}

export type FiscalAccessDependencies = {
  loadMembership: (userId: string, clinicId: string) => Promise<ClinicUserMembership | null>;
  isUnitInClinic: (clinicId: string, unitId: string) => Promise<boolean>;
  hasExplicitUnitEmitterLink: (clinicId: string, unitId: string) => Promise<boolean>;
  env?: Record<string, string | undefined>;
};

const defaultDeps: FiscalAccessDependencies = {
  loadMembership: loadClinicUserMembership,
  isUnitInClinic: assertUnitInClinic,
  hasExplicitUnitEmitterLink: hasExplicitUnitEmitterLinkDb,
};

/**
 * Avalia permissão fiscal SEM wildcard (nem mesmo `CADMIN` recebe permissões não listadas).
 */
export function hasExplicitFiscalPermission(
  role: string | null | undefined,
  operationalAreas: readonly string[] | null | undefined,
  permission: HubFiscalPermission,
): boolean {
  const normalizedRole = role ? (String(role).toUpperCase() as Role) : ('' as Role);
  const rolePerms = PERMISSIONS[normalizedRole] ?? [];
  if (isNonWildcardFiscalPermission(permission)) {
    return rolePerms.includes(permission);
  }
  if (rolePerms.includes(permission)) return true;
  const areaPerms = permissionsFromOperationalAreas(
    sanitizeOperationalAreas(operationalAreas ?? []),
  );
  return areaPerms.includes(permission);
}

export class FiscalScopeConflictError extends Error {
  constructor(readonly key: string) {
    super(`${key} divergente entre query, rota e corpo.`);
  }
}

/**
 * Lê o identificador de escopo de query, rota e corpo. Valores diferentes entre as fontes são
 * recusados: o handler não pode usar um escopo diferente do que o middleware validou.
 */
export function extractQueryOrParam(req: Request, key: string): string | null {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const sources = [req.query?.[key], req.params?.[key], body[key]];
  const values = new Set<string>();
  for (const raw of sources) {
    if (raw == null) continue;
    if (Array.isArray(raw)) throw new FiscalScopeConflictError(key);
    const s = String(raw).trim();
    if (s !== '') values.add(s.toLowerCase());
  }
  if (values.size > 1) throw new FiscalScopeConflictError(key);
  return values.size === 1 ? [...values][0] : null;
}

export type RequireFiscalAccessOptions = {
  permission: HubFiscalPermission;
  /** Quando true, exige `unit_id` explícito (nunca faz fallback para unidade principal). */
  requireUnitId?: boolean;
  /** Quando true, exige vínculo explícito unidade → emitente (sem fallback para `clinics.cnpj`). */
  requireExplicitEmitterLink?: boolean;
  deps?: Partial<FiscalAccessDependencies>;
};

export function requireFiscalFoundationAccess(opts: RequireFiscalAccessOptions) {
  const deps: FiscalAccessDependencies = {
    ...defaultDeps,
    ...opts.deps,
  };

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ error: 'Usuário não autenticado', code: 'UNAUTHENTICATED' });
      }

      const clinicId = extractQueryOrParam(req, 'clinic_id');
      if (!clinicId || !UUID_REGEX.test(clinicId)) {
        return res.status(400).json({
          error: 'clinic_id válido é obrigatório',
          code: 'INVALID_CLINIC_ID',
        });
      }

      // Camadas 1-4: ambiente autorizado, feature flag, allowlist sem wildcard, bloqueio de produção
      const feature = evaluateFiscalFeatureAccess(clinicId, deps.env ?? process.env);
      if (!feature.enabled) {
        return res.status(403).json({
          error: 'Módulo Fiscal indisponível para este ambiente ou clínica.',
          code: 'FISCAL_MODULE_DISABLED',
          reason: feature.denyReason,
        });
      }

      // Camada 5: membership ativo na clínica (sem bypass por metadata ou is_beta)
      const membership = await deps.loadMembership(userId, clinicId);
      if (!membership || String(membership.status).toLowerCase() !== 'active') {
        return res.status(403).json({
          error: 'Sem vínculo ativo na clínica autenticada.',
          code: 'FISCAL_MEMBERSHIP_REQUIRED',
        });
      }

      const operationalAreas = sanitizeOperationalAreas(membership.operational_areas ?? []);

      // Camada 6: RBAC explícito sem wildcard
      if (!hasExplicitFiscalPermission(membership.role, operationalAreas, opts.permission)) {
        return res.status(403).json({
          error: 'Permissão fiscal negada.',
          code: 'FISCAL_PERMISSION_DENIED',
          required_permission: opts.permission,
        });
      }

      // Camada 7: escopo de unidade (zero fallback silencioso para units.is_main)
      const roleKey = String(membership.role).toUpperCase() as Role;
      const canViewAllUnits = (PERMISSIONS[roleKey] ?? []).includes('unit.view.all');
      const membershipUnitId = membership.unit_id ? String(membership.unit_id).trim() : null;
      const requestedUnitId = extractQueryOrParam(req, 'unit_id');

      if (requestedUnitId && !UUID_REGEX.test(requestedUnitId)) {
        return res.status(400).json({
          error: 'unit_id inválido.',
          code: 'INVALID_UNIT_ID',
        });
      }

      let resolvedUnitId: string | null = null;
      if (requestedUnitId) {
        const belongsToClinic = await deps.isUnitInClinic(clinicId, requestedUnitId);
        if (!belongsToClinic) {
          return res.status(403).json({
            error: 'Unidade fora da clínica autenticada.',
            code: 'FISCAL_UNIT_OUT_OF_CLINIC',
          });
        }
        if (!canViewAllUnits) {
          if (!membershipUnitId || requestedUnitId !== membershipUnitId) {
            return res.status(403).json({
              error: 'Sem permissão para operar nesta unidade.',
              code: 'FISCAL_UNIT_SCOPE_DENIED',
            });
          }
        }
        resolvedUnitId = requestedUnitId;
      } else {
        if (!canViewAllUnits) {
          if (!membershipUnitId) {
            return res.status(403).json({
              error: 'Usuário sem unidade vinculada para acesso fiscal.',
              code: 'FISCAL_USER_UNIT_REQUIRED',
            });
          }
          resolvedUnitId = membershipUnitId;
        } else if (opts.requireUnitId) {
          return res.status(400).json({
            error: 'unit_id explícito é obrigatório (fallback para unidade principal é proibido).',
            code: 'FISCAL_UNIT_ID_REQUIRED',
          });
        }
      }

      // Camada 8: vínculo explícito unidade → emitente (quando requerido)
      if (opts.requireExplicitEmitterLink) {
        if (!resolvedUnitId) {
          return res.status(400).json({
            error: 'unit_id explícito é obrigatório para validar o vínculo com o emitente fiscal.',
            code: 'FISCAL_UNIT_ID_REQUIRED',
          });
        }
        const linked = await deps.hasExplicitUnitEmitterLink(clinicId, resolvedUnitId);
        if (!linked) {
          return res.status(409).json({
            error:
              'Unidade sem associação explícita a um emitente fiscal configurado (fallback silencioso proibido).',
            code: 'FISCAL_MISSING_UNIT_EMITTER_LINK',
          });
        }
      }

      req.fiscalContext = {
        userId,
        clinicId,
        role: membership.role,
        operationalAreas,
        scopedUnitId: resolvedUnitId,
        canViewAllUnits,
        feature,
      };

      return next();
    } catch (e) {
      if (e instanceof FiscalScopeConflictError) {
        return res.status(400).json({
          error: `${e.key} informado com valores diferentes na URL e no corpo da requisição.`,
          code: 'FISCAL_SCOPE_CONFLICT',
          field: e.key,
        });
      }
      console.error('[fiscalMiddleware] unexpected error', e);
      return res.status(500).json({
        error: 'Erro interno na validação de segurança fiscal.',
        code: 'FISCAL_GUARD_ERROR',
      });
    }
  };
}

/**
 * Garante que a Fatia 1 expõe apenas endpoints de fundação e leitura,
 * sem nenhuma capacidade de transmitir documentos fiscais ou mutar estado.
 */
export function rejectFiscalMutationsInFoundation(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return next();
  }
  return res.status(405).json({
    error:
      'Operação bloqueada na Fatia 1 (Fundação Fiscal): somente leitura permitida; transmissão e mutações fiscais estão desabilitadas.',
    code: 'FISCAL_FOUNDATION_READ_ONLY',
  });
}
