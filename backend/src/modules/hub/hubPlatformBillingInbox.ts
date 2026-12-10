/**
 * Fase 1B — Inbox durável de webhooks Mercado Pago (SaaS Hub).
 * Distinto de hub_payment_webhook_inbox (Recebe / tutor).
 */
import { createHash } from 'crypto';
import { supabaseAdmin } from '../../config/supabase.js';

export function buildPlatformBillingDedupeKey(input: {
  source: string;
  topic?: string | null;
  dataId?: string | null;
  requestId?: string | null;
}): string {
  const basis = [
    'mercadopago',
    input.source,
    input.topic || '',
    input.dataId || '',
    input.requestId || '',
  ].join('|');
  return createHash('sha256').update(basis).digest('hex');
}

/** Persistência ANTES do ACK HTTP. Dedup UNIQUE(provider, dedupe_key). */
export async function enqueuePlatformBillingInbox(input: {
  source: 'webhook' | 'sync' | 'reconcile' | 'admin_reprocess';
  topic?: string | null;
  dataId?: string | null;
  requestId?: string | null;
  payload: Record<string, unknown>;
  clinicId?: string | null;
}) {
  const dedupe_key = buildPlatformBillingDedupeKey({
    source: input.source,
    topic: input.topic,
    dataId: input.dataId,
    requestId: input.requestId,
  });

  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from('hub_platform_billing_webhook_inbox')
    .upsert(
      {
        clinic_id: input.clinicId ?? null,
        provider: 'mercadopago',
        dedupe_key,
        source: input.source,
        topic: input.topic ?? null,
        data_id: input.dataId ?? null,
        payload: input.payload,
        status: 'received',
        next_attempt_at: now,
        updated_at: now,
      },
      { onConflict: 'provider,dedupe_key', ignoreDuplicates: true },
    )
    .select('*')
    .maybeSingle();

  if (data) return data;

  const { data: existing, error: fetchErr } = await supabaseAdmin
    .from('hub_platform_billing_webhook_inbox')
    .select('*')
    .eq('provider', 'mercadopago')
    .eq('dedupe_key', dedupe_key)
    .maybeSingle();
  if (existing) return existing;
  if (error && !String(error.message || '').includes('duplicate')) throw error;
  if (fetchErr) throw fetchErr;
  throw new Error('Falha ao enfileirar webhook de billing SaaS');
}
