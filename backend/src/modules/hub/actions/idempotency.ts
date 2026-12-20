import { supabaseAdmin } from '../../../config/supabase';
import type { ActionResult } from './types';

const MEMORY = new Map<string, { result: ActionResult; requestHash: string | null; expiresAt: number }>();
const TTL_MS = 24 * 60 * 60 * 1000;

function memKey(userId: string, actionId: string, key: string): string {
  return `${userId}:${actionId}:${key}`;
}

export async function lookupIdempotency(opts: {
  userId: string;
  clinicId: string;
  actionId: string;
  key: string;
  requestHash?: string | null;
}): Promise<ActionResult | null> {
  const k = memKey(opts.userId, opts.actionId, opts.key);
  const hit = MEMORY.get(k);
  if (hit && hit.expiresAt > Date.now()) {
    if (opts.requestHash && hit.requestHash && hit.requestHash !== opts.requestHash) {
      return {
        status: 'resource_conflict',
        message: 'A mesma chave de idempotência foi reenviada com outro conteúdo.',
      };
    }
    return hit.result;
  }

  const { data, error } = await supabaseAdmin
    .from('hub_action_idempotency_keys')
    .select('result, request_hash')
    .eq('user_id', opts.userId)
    .eq('clinic_id', opts.clinicId)
    .eq('action_id', opts.actionId)
    .eq('idempotency_key', opts.key)
    .maybeSingle();
  if (error || !data) return null;
  if (opts.requestHash && data.request_hash && data.request_hash !== opts.requestHash) {
    return {
      status: 'resource_conflict',
      message: 'A mesma chave de idempotência foi reenviada com outro conteúdo.',
    };
  }
  return (data.result as ActionResult) ?? null;
}

export async function storeIdempotency(opts: {
  userId: string;
  clinicId: string;
  actionId: string;
  key: string;
  result: ActionResult;
  requestHash?: string | null;
  connectionId?: string | null;
}): Promise<void> {
  const k = memKey(opts.userId, opts.actionId, opts.key);
  MEMORY.set(k, {
    result: opts.result,
    requestHash: opts.requestHash ?? null,
    expiresAt: Date.now() + TTL_MS,
  });

  const { error } = await supabaseAdmin.from('hub_action_idempotency_keys').upsert(
    {
      user_id: opts.userId,
      clinic_id: opts.clinicId,
      action_id: opts.actionId,
      idempotency_key: opts.key,
      result: opts.result,
      request_hash: opts.requestHash ?? null,
      connection_id: opts.connectionId ?? null,
      created_at: new Date().toISOString(),
    },
    { onConflict: 'user_id,clinic_id,action_id,idempotency_key' },
  );
  if (error) {
    console.warn('[actions] idempotency store failed', error.message);
  }
}

export function clearIdempotencyForTests(): void {
  MEMORY.clear();
}
