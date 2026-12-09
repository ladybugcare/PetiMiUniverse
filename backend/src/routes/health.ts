import express, { type Request, type Response } from 'express';
import { authenticateUser } from '../middleware/authMiddleware';
import { getSystemHealth } from '../controllers/healthController';
import { evaluateFiscalFeatureAccess } from '../modules/hub/fiscal/fiscalFeatureFlag';
import {
  FISCAL_NFE55_COMMERCIAL_COMPILED_LOCK,
  FISCAL_PRODUCTION_EMISSION_COMPILED_LOCK,
} from '../modules/hub/fiscal/contracts/security';

function envToken(raw: string | undefined): string | null {
  const t = raw?.trim().toLowerCase();
  return t ? t : null;
}

/** Identificação do build publicado — sem segredos, sem dependência do Supabase. */
export function buildVersionPayload(env: Record<string, string | undefined> = process.env) {
  const commitHash =
    envToken(env.RAILWAY_GIT_COMMIT_SHA) ??
    envToken(env.VERCEL_GIT_COMMIT_SHA) ??
    envToken(env.GIT_COMMIT_SHA) ??
    null;
  const deploymentEnv =
    envToken(env.HUB_FISCAL_DEPLOYMENT_ENV) ??
    envToken(env.RAILWAY_ENVIRONMENT_NAME) ??
    envToken(env.NODE_ENV);
  // Sem clinic_id, a avaliação para no último passo (CLINIC_ID_INVALID) quando todas as travas anteriores passam.
  const fiscalGate = evaluateFiscalFeatureAccess(null, env);
  return {
    service: 'petivet-api',
    commitHash,
    commit_hash: commitHash,
    deployment_env: deploymentEnv,
    node_version: process.version,
    fiscal: {
      production_emission_compiled_lock: FISCAL_PRODUCTION_EMISSION_COMPILED_LOCK,
      nfe55_commercial_compiled_lock: FISCAL_NFE55_COMMERCIAL_COMPILED_LOCK,
      tp_amb_allowed: 2,
      module_gate:
        fiscalGate.denyReason === 'CLINIC_ID_INVALID'
          ? 'allowlist_only'
          : (fiscalGate.denyReason ?? 'allowlist_only'),
    },
  };
}

export function versionHealthHandler(_req: Request, res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json(buildVersionPayload());
}

/**
 * Liveness — sem Supabase (probes Railway / balanceadores).
 * Montado em `app.ts` **antes** do CORS: probes e `curl` não enviam `Origin`;
 * o CORS global em produção rejeitava essas requisições com 500.
 */
export function liveHealthHandler(_req: Request, res: Response): void {
  // Público, sem credenciais — permite leitura a partir de qualquer origem (ex.: fetch de diagnóstico)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.status(200).json({ status: 'ok', service: 'petivet-api' });
}

const router = express.Router();

// Health check detalhado (requer autenticação de admin)
router.get('/system', authenticateUser, getSystemHealth);

export default router;

