import type { Request, Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../middleware/errorHandler.js';
import { ValidationError } from '../../../utils/errors.js';
import { supabaseAdmin } from '../../../config/supabase.js';
import {
  assertRecebeCreateAccess,
  buildRecebeSessionAddon,
  getRecebeGrant,
  upsertRecebeGrant,
} from './recebeEntitlements.js';
import {
  getClinicInfinitePayConfig,
  serializeConfigPublic,
  upsertInfinitePayConfig,
} from './recebeConfigService.js';
import {
  cancelLocalRecebeIntent,
  createOrReusePaymentIntent,
  listIntentsForSource,
} from './recebeIntentService.js';
import { enqueueRecebeInbox, pollRecebeInbox, processInboxItem } from './recebeInbox.js';
import { listOpenExceptions, resolvePaymentException } from './recebeExceptions.js';
import { isRecebeFeatureEnabled } from './recebeFeatureFlag.js';
import { maskApiKeyLast4 } from './recebeSecrets.js';

function clinicIdFrom(req: Request): string {
  const raw = req.body?.clinic_id || req.query?.clinic_id || req.params?.clinicId;
  if (!raw) throw new ValidationError('clinic_id é obrigatório');
  return String(raw);
}

/** GET /api/hub/recebe/status */
export const getRecebeStatus = asyncHandler(async (req: Request, res: Response) => {
  const clinicId = clinicIdFrom(req);
  const addon = await buildRecebeSessionAddon(clinicId);
  const config = await getClinicInfinitePayConfig(clinicId);
  let last4: string | null = null;
  if (config?.current_version_id) {
    const { data: secret } = await supabaseAdmin
      .from('hub_tutor_payment_provider_secrets')
      .select('api_key_last4')
      .eq('config_version_id', config.current_version_id)
      .maybeSingle();
    last4 = secret?.api_key_last4 ?? null;
  }
  res.json({
    addon,
    config: serializeConfigPublic(config, last4),
  });
});

/** PUT /api/hub/recebe/provider/infinitepay — CADMIN manage */
export const putInfinitePayConfig = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
    handle: z.string().min(1),
    api_key: z.string().min(10),
    default_valid_hours: z.number().int().min(1).max(24 * 30).optional(),
    unit_id: z.string().uuid().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  if (!isRecebeFeatureEnabled()) {
    return res.status(403).json({ error: 'Petmi Recebe desabilitado neste ambiente', code: 'RECEBE_FLAG_DISABLED' });
  }
  const grant = await getRecebeGrant(parsed.data.clinic_id);
  if (!grant || grant.status !== 'active') {
    return res.status(403).json({
      error: 'Ative o add-on Petmi Recebe antes de configurar o provedor',
      code: 'RECEBE_GRANT_REQUIRED',
    });
  }
  const result = await upsertInfinitePayConfig({
    clinicId: parsed.data.clinic_id,
    unitId: parsed.data.unit_id,
    handle: parsed.data.handle,
    apiKey: parsed.data.api_key,
    defaultValidHours: parsed.data.default_valid_hours,
    actorUserId: req.user?.id ?? null,
  });
  res.json({
    config: serializeConfigPublic(result.config, result.api_key_masked?.slice(-4)),
    api_key_masked: result.api_key_masked,
  });
});

/** POST /api/hub/recebe/intents */
export const postRecebeIntent = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
    source_type: z.enum(['comanda', 'charge_bundle']),
    source_id: z.string().uuid(),
    receivable_ids: z.array(z.string().uuid()).min(1),
    description: z.string().min(1).max(200).optional(),
    unit_id: z.string().uuid().nullable().optional(),
    guardian_id: z.string().uuid().nullable().optional(),
    force_new: z.boolean().optional(),
    customer: z
      .object({
        name: z.string().optional(),
        email: z.string().optional(),
        phone_number: z.string().optional(),
      })
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);

  try {
    await assertRecebeCreateAccess(parsed.data.clinic_id);
    const out = await createOrReusePaymentIntent({
      clinicId: parsed.data.clinic_id,
      sourceType: parsed.data.source_type,
      sourceId: parsed.data.source_id,
      receivableIds: parsed.data.receivable_ids,
      description:
        parsed.data.description ||
        (parsed.data.source_type === 'comanda' ? 'Cobrança comanda' : 'Cobrança lote'),
      unitId: parsed.data.unit_id,
      guardianId: parsed.data.guardian_id,
      customer: parsed.data.customer,
      actorUserId: req.user?.id ?? null,
      forceNew: parsed.data.force_new === true,
    });
    res.status(out.reused ? 200 : 201).json({
      intent: publicIntent(out.intent),
      reused: out.reused,
    });
  } catch (e: unknown) {
    const err = e as Error & { status?: number; code?: string; intent_id?: string };
    const status = err.status || 500;
    return res.status(status).json({
      error: err.message,
      code: err.code,
      intent_id: err.intent_id,
    });
  }
});

/** GET /api/hub/recebe/intents?clinic_id&source_type&source_id */
export const getRecebeIntents = asyncHandler(async (req: Request, res: Response) => {
  const clinicId = clinicIdFrom(req);
  const sourceType = String(req.query.source_type || '');
  const sourceId = String(req.query.source_id || '');
  if (sourceType !== 'comanda' && sourceType !== 'charge_bundle') {
    throw new ValidationError('source_type inválido');
  }
  if (!sourceId) throw new ValidationError('source_id é obrigatório');
  const intents = await listIntentsForSource({
    clinicId,
    sourceType,
    sourceId,
  });
  res.json({ intents: intents.map(publicIntent) });
});

/** POST /api/hub/recebe/intents/:id/cancel — cancela o link no Hub */
export const postCancelRecebeIntent = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  const intentId = String(req.params.id || '');
  if (!intentId) throw new ValidationError('id do intent é obrigatório');

  try {
    const out = await cancelLocalRecebeIntent({
      clinicId: parsed.data.clinic_id,
      intentId,
      actorUserId: req.user?.id ?? null,
    });
    res.json({
      intent: publicIntent(out.intent as Record<string, unknown>),
      already: out.already,
    });
  } catch (e: unknown) {
    const err = e as Error & { status?: number; code?: string };
    return res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

/** GET /api/hub/recebe/exceptions */
export const getRecebeExceptions = asyncHandler(async (req: Request, res: Response) => {
  const clinicId = clinicIdFrom(req);
  const items = await listOpenExceptions(clinicId);
  res.json({ exceptions: items });
});

/** POST /api/hub/recebe/exceptions/:id/resolve */
export const postResolveRecebeException = asyncHandler(async (req: Request, res: Response) => {
  const clinicId = clinicIdFrom(req);
  const schema = z.object({
    clinic_id: z.string().uuid(),
    action: z.enum([
      'allocate_now',
      'grant_customer_credit',
      'mark_external_refund_done',
      'writeoff_after_refund',
    ]),
    notes: z.string().optional(),
    guardian_id: z.string().uuid().optional(),
    credit_amount: z.number().positive().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  try {
    const updated = await resolvePaymentException({
      clinicId,
      exceptionId: String(req.params.id),
      action: parsed.data.action,
      actorUserId: req.user!.id,
      notes: parsed.data.notes,
      guardianId: parsed.data.guardian_id,
      creditAmount: parsed.data.credit_amount,
    });
    res.json({ exception: updated });
  } catch (e: unknown) {
    const err = e as Error & { status?: number };
    return res.status(err.status || 500).json({ error: err.message });
  }
});

/** POST /api/hub/recebe/inbox/poll — internal/cron */
export const postRecebeInboxPoll = asyncHandler(async (req: Request, res: Response) => {
  const secret = process.env.CRON_SECRET;
  const hdr = String(req.headers['x-cron-secret'] || '');
  if (!secret || hdr !== secret) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const results = await pollRecebeInbox(20);
  res.json({ results });
});

/** POST /api/hub/recebe/inbox/:id/reprocess */
export const postRecebeInboxReprocess = asyncHandler(async (req: Request, res: Response) => {
  const result = await processInboxItem(String(req.params.id), `admin:${req.user?.id || 'unknown'}`);
  res.json({ result });
});

/** POST /api/hub/recebe/verify — confirmação manual com ids do provedor */
export const postRecebeManualVerify = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
    order_nsu: z.string().min(1),
    transaction_nsu: z.string().min(1),
    slug: z.string().min(1),
    receipt_url: z.string().url().optional(),
    capture_method: z.enum(['pix', 'credit_card']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);

  const { data: intent } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, clinic_id')
    .eq('clinic_id', parsed.data.clinic_id)
    .eq('order_nsu', parsed.data.order_nsu)
    .maybeSingle();
  if (!intent) {
    return res.status(404).json({ error: 'Intent não encontrado para order_nsu nesta clínica' });
  }

  const inbox = await enqueueRecebeInbox({
    source: 'manual_verify',
    clinicId: parsed.data.clinic_id,
    eventType: 'paid',
    payload: {
      order_nsu: parsed.data.order_nsu,
      transaction_nsu: parsed.data.transaction_nsu,
      slug: parsed.data.slug,
      invoice_slug: parsed.data.slug,
      receipt_url: parsed.data.receipt_url,
      capture_method: parsed.data.capture_method,
      event: 'paid',
    },
  });
  const result = inbox?.id ? await processInboxItem(String(inbox.id), `verify:${req.user?.id}`) : null;
  res.json({ ok: true, inbox_id: inbox?.id ?? null, result });
});

/** Public webhook */
export const postPublicInfinitePayWebhook = asyncHandler(async (req: Request, res: Response) => {
  const payload = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
    string,
    unknown
  >;
  const eventType = String(payload.event || payload.type || 'paid');
  try {
    await enqueueRecebeInbox({
      source: 'webhook',
      payload,
      eventType,
    });
    // Processamento best-effort após ACK path: fire-and-forget poll de 1
    void pollRecebeInbox(3);
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error('[recebe] webhook enqueue', e);
    res.status(400).json({ error: 'enqueue_failed' });
  }
});

/** Public redirect helper — also enqueues */
export const postPublicInfinitePayRedirect = asyncHandler(async (req: Request, res: Response) => {
  const q = { ...req.query, ...req.body } as Record<string, unknown>;
  const payload = {
    order_nsu: q.order_nsu,
    transaction_nsu: q.transaction_nsu,
    slug: q.slug,
    invoice_slug: q.slug,
    receipt_url: q.receipt_url,
    capture_method: q.capture_method,
    event: 'paid',
  };
  await enqueueRecebeInbox({ source: 'redirect', payload, eventType: 'paid' });
  void pollRecebeInbox(3);
  res.status(200).json({ ok: true, message: 'Pagamento recebido — processando confirmação' });
});

/** Admin platform: grant Recebe */
export const adminUpsertRecebeGrant = asyncHandler(async (req: Request, res: Response) => {
  const role = String(req.user?.role || '').toLowerCase();
  if (role !== 'admin') return res.status(403).json({ error: 'Acesso negado' });
  const schema = z.object({
    status: z.enum(['active', 'suspended', 'canceled']),
    source: z.enum([
      'founder_comp',
      'promo',
      'manual',
      'plan_included',
      'addon_purchase',
      'internal_dev',
    ]),
    reason: z.string().optional(),
    notes: z.string().optional(),
    starts_at: z.string().optional(),
    ends_at: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  const clinicId = String(req.params.clinicId || '');
  const grant = await upsertRecebeGrant({
    clinicId,
    status: parsed.data.status,
    source: parsed.data.source,
    reason: parsed.data.reason,
    notes: parsed.data.notes,
    startsAt: parsed.data.starts_at,
    endsAt: parsed.data.ends_at,
    actorUserId: req.user?.id,
  });
  res.json({ grant });
});

export const adminGetRecebeGrant = asyncHandler(async (req: Request, res: Response) => {
  const role = String(req.user?.role || '').toLowerCase();
  if (role !== 'admin') return res.status(403).json({ error: 'Acesso negado' });
  const grant = await getRecebeGrant(String(req.params.clinicId));
  res.json({
    grant,
    feature_enabled: isRecebeFeatureEnabled(),
  });
});

function publicIntent(intent: Record<string, unknown>) {
  return {
    id: intent.id,
    status: intent.status,
    provider: intent.provider,
    channel: intent.channel,
    source_type: intent.source_type,
    source_id: intent.source_id,
    amount_cents: intent.amount_cents,
    checkout_url: intent.checkout_url,
    valid_until: intent.valid_until,
    order_nsu: intent.order_nsu,
    created_at: intent.created_at,
  };
}

void maskApiKeyLast4;
