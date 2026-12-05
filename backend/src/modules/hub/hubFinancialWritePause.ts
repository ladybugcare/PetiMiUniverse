import type { Request, Response, NextFunction } from 'express';
import { supabaseAdmin } from '../../config/supabase.js';

const FLAG_KEY = 'financial_writes_paused';
const CACHE_MS = 2000;

let cached: { paused: boolean; at: number } | null = null;

/** Env força pausa mesmo sem flag no DB (cutover / emergência). */
function envForcesPause(): boolean {
  const v = String(process.env.HUB_FINANCIAL_WRITES_PAUSED ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

export async function isFinancialWritesPaused(): Promise<boolean> {
  if (envForcesPause()) return true;
  const now = Date.now();
  if (cached && now - cached.at < CACHE_MS) return cached.paused;
  try {
    const { data } = await supabaseAdmin
      .from('hub_ops_flags')
      .select('flag_value')
      .eq('flag_key', FLAG_KEY)
      .maybeSingle();
    const paused = String(data?.flag_value ?? 'off').toLowerCase() === 'on';
    cached = { paused, at: now };
    return paused;
  } catch {
    // Tabela ausente (migration ainda não aplicada): não pausar.
    cached = { paused: false, at: now };
    return false;
  }
}

export function invalidateFinancialWritePauseCache(): void {
  cached = null;
}

export async function setFinancialWritesPaused(opts: {
  paused: boolean;
  updatedBy?: string | null;
}): Promise<void> {
  const flag_value = opts.paused ? 'on' : 'off';
  const { error } = await supabaseAdmin.from('hub_ops_flags').upsert(
    {
      flag_key: FLAG_KEY,
      flag_value,
      updated_at: new Date().toISOString(),
      updated_by: opts.updatedBy ?? null,
    },
    { onConflict: 'flag_key' },
  );
  if (error) throw new Error(error.message || 'Falha ao atualizar flag de cutover');
  invalidateFinancialWritePauseCache();
}

/**
 * Bloqueia mutações financeiras durante cutover (migration 194 ↔ API).
 * Leituras seguem liberadas.
 */
export async function requireFinancialWritesEnabled(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (await isFinancialWritesPaused()) {
      res.status(503).json({
        error:
          'Escritas financeiras pausadas para manutenção/cutover. Tente novamente em instantes.',
        code: 'FINANCIAL_WRITES_PAUSED',
      });
      return;
    }
    next();
  } catch (e) {
    next(e);
  }
}

/** Guard para serviços/RPC wrappers (jobs e controllers). */
export async function assertFinancialWritesEnabled(): Promise<void> {
  if (await isFinancialWritesPaused()) {
    const err = new Error('FINANCIAL_WRITES_PAUSED') as Error & { status?: number; code?: string };
    err.status = 503;
    err.code = 'FINANCIAL_WRITES_PAUSED';
    throw err;
  }
}
