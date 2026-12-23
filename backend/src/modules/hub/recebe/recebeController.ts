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
import { isRecebeTapFeatureEnabled } from './recebeTapFeatureFlag.js';
import {
  assertRecebeMercadoPagoChargeEnabled,
  isRecebeMercadoPagoFeatureEnabled,
} from './recebeMercadoPagoFeatureFlag.js';
import { checkPermission } from '../../../middleware/authMiddleware.js';
import { evaluateRecebeCheckoutEligibility } from './recebeCheckoutEligibility.js';
import { isRecebeMercadoPagoOAuthFeatureEnabled } from './recebeMercadoPagoOAuthFlag.js';
import { getRecebeMercadoPagoPublicConnection } from './recebeMercadoPagoController.js';
import {
  unavailableRecebeMpConnectionView,
  type RecebeMpConnectionPublicView,
} from './recebeMercadoPagoConnectionService.js';
import { isTutorPaymentProviderId } from './providers/types.js';
import { maskApiKeyLast4 } from './recebeSecrets.js';
import { createTapIntent, cancelTapIntent } from './recebeTapIntentService.js';
import {
  claimTapHandoff,
  getTapIntentStatus,
  recordTapReturn,
  reissueTapHandoff,
} from './recebeTapHandoffService.js';
import { confirmTapNoPayment, confirmTapPayment, reportTapExternalRefund } from './recebeTapConfirmService.js';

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
      .eq('purpose', 'api_key')
      .maybeSingle();
    last4 = secret?.api_key_last4 ?? null;
  }
  const publicConfig = serializeConfigPublic(config, last4);
  const tapEnvEnabled = isRecebeTapFeatureEnabled();
  const tapClinicEnabled = publicConfig?.infinite_tap_enabled === true;
  const mercadoPagoEnabled = isRecebeMercadoPagoFeatureEnabled();
  const mercadoPagoOAuthEnabled = isRecebeMercadoPagoOAuthFeatureEnabled();
  let mercadoPagoConnection: RecebeMpConnectionPublicView = unavailableRecebeMpConnectionView();
  try {
    mercadoPagoConnection = await getRecebeMercadoPagoPublicConnection(clinicId);
  } catch {
    // Falha no Mercado Pago não pode derrubar a InfinitePay nem fingir conta não conectada.
    mercadoPagoConnection = unavailableRecebeMpConnectionView();
  }
  let checkout: Awaited<ReturnType<typeof evaluateRecebeCheckoutEligibility>> = {
    eligible_providers: [],
    providers: [],
  };
  try {
    const canCreate = req.user?.id
      ? await checkPermission(req.user.id, clinicId, 'hub.recebe.create')
      : false;
    checkout = await evaluateRecebeCheckoutEligibility({ clinicId, canCreate });
  } catch {
    // Falha na elegibilidade não reabilita InfinitePay por configuração antiga.
  }
  const mercadoPagoEligible = checkout.eligible_providers.includes('mercadopago');
  res.json({
    addon,
    config: publicConfig,
    tap_env_enabled: tapEnvEnabled,
    tap_enabled: tapEnvEnabled && tapClinicEnabled && publicConfig?.status === 'ready',
    mercadopago: {
      feature_enabled: mercadoPagoEnabled,
      oauth_feature_enabled: mercadoPagoOAuthEnabled,
      available: mercadoPagoEligible,
      connection: {
        ...mercadoPagoConnection,
        charges_available: mercadoPagoEligible,
      },
    },
    checkout,
    providers: checkout.providers.length
      ? checkout.providers.map((provider) => ({
          id: provider.id,
          name: provider.name,
          configured: provider.configured,
          status: provider.status,
          charges_available: provider.eligible,
          oauth_feature_enabled: provider.id === 'mercadopago' ? mercadoPagoOAuthEnabled : undefined,
          charge_feature_enabled: provider.id === 'mercadopago' ? mercadoPagoEnabled : undefined,
          unavailable_reason: provider.reason,
          unavailable_message: provider.message,
        }))
      : [
          {
            id: 'infinitepay',
            name: 'InfinitePay',
            configured: publicConfig?.status === 'ready',
            status: publicConfig?.status || 'incomplete',
          },
          {
            id: 'mercadopago',
            name: 'Mercado Pago',
            configured: mercadoPagoConnection.status === 'connected' || mercadoPagoConnection.status === 'charges_disabled',
            status: mercadoPagoConnection.status,
            charges_available: false,
            oauth_feature_enabled: mercadoPagoOAuthEnabled,
            charge_feature_enabled: mercadoPagoEnabled,
          },
        ],
  });
});

/** PUT /api/hub/recebe/provider/infinitepay — CADMIN manage */
export const putInfinitePayConfig = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
    handle: z.string().min(1),
    api_key: z.string().min(10).optional(),
    default_valid_hours: z.number().int().min(1).max(24 * 30).optional(),
    unit_id: z.string().uuid().nullable().optional(),
    infinite_tap_enabled: z.boolean().optional(),
    doc_number: z.string().max(20).nullable().optional(),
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
    infiniteTapEnabled: parsed.data.infinite_tap_enabled,
    docNumber: parsed.data.doc_number,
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
    provider: z.enum(['infinitepay', 'mercadopago']).optional(),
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
    if (parsed.data.provider === 'mercadopago') {
      assertRecebeMercadoPagoChargeEnabled();
    }
    const out = await createOrReusePaymentIntent({
      clinicId: parsed.data.clinic_id,
      sourceType: parsed.data.source_type,
      sourceId: parsed.data.source_id,
      receivableIds: parsed.data.receivable_ids,
      provider:
        parsed.data.provider && isTutorPaymentProviderId(parsed.data.provider)
          ? parsed.data.provider
          : undefined,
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
  res.json({
    intents: intents.map((intent) => ({
      ...publicIntent(intent),
      payment_state: 'payment_state' in intent ? intent.payment_state : undefined,
    })),
  });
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
    provider: 'infinitepay',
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
      provider: 'infinitepay',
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
  await enqueueRecebeInbox({ provider: 'infinitepay', source: 'redirect', payload, eventType: 'paid' });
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

function sendRecebeError(res: Response, e: unknown) {
  const err = e as Error & { status?: number; code?: string; intent_id?: string; hint?: string };
  if (!err.status && /^(Nova cobrança|Baixa manual|Alocação) bloqueada/.test(String(err.message || ''))) {
    return res.status(409).json({
      error: err.message,
      code: err.hint || 'RECEBE_PAYMENT_UNRESOLVED',
    });
  }
  return res.status(err.status || 500).json({
    error: err.message,
    code: err.code,
    intent_id: err.intent_id,
  });
}

function publicTapIntent(intent: Record<string, unknown>) {
  return {
    ...publicIntent(intent),
    request_payload: intent.request_payload ?? null,
  };
}

/** POST /api/hub/recebe/tap/intents */
export const postRecebeTapIntent = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
    source_type: z.literal('comanda'),
    source_id: z.string().uuid(),
    receivable_ids: z.array(z.string().uuid()).min(1),
    payment_method: z.enum(['credit', 'debit']),
    installments: z.number().int().min(1).max(12).optional(),
    amount_cents: z.number().int().positive().optional(),
    unit_id: z.string().uuid().nullable().optional(),
    guardian_id: z.string().uuid().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  try {
    const out = await createTapIntent({
      clinicId: parsed.data.clinic_id,
      sourceId: parsed.data.source_id,
      receivableIds: parsed.data.receivable_ids,
      paymentMethod: parsed.data.payment_method,
      installments: parsed.data.installments ?? 1,
      amountCents: parsed.data.amount_cents,
      unitId: parsed.data.unit_id,
      guardianId: parsed.data.guardian_id,
      actorUserId: req.user?.id ?? null,
    });
    res.status(201).json({
      intent: publicTapIntent(out.intent as Record<string, unknown>),
      qr_url: out.handoff.qrUrl,
      handoff_id: out.handoff.handoffId,
      handoff_expires_at: out.handoff.expiresAt,
    });
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
});

/** GET /api/hub/recebe/tap/intents/:id */
export const getRecebeTapIntent = asyncHandler(async (req: Request, res: Response) => {
  const clinicId = clinicIdFrom(req);
  const intentId = String(req.params.id || '');
  if (!intentId) throw new ValidationError('id do intent é obrigatório');
  try {
    const out = await getTapIntentStatus({ clinicId, intentId });
    if (String(out.intent.channel) !== 'infinite_tap') {
      return res.status(409).json({ error: 'Intent não é InfiniteTap' });
    }
    res.json({
      intent: publicTapIntent(out.intent as Record<string, unknown>),
      handoff: out.handoff,
      transaction: out.transaction,
    });
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
});

/** POST /api/hub/recebe/tap/intents/:id/handoff — regenera QR invalidando pending */
export const postRecebeTapHandoffReissue = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
    expected_handoff_id: z.string().uuid().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  const intentId = String(req.params.id || '');
  if (!intentId) throw new ValidationError('id do intent é obrigatório');
  try {
    const handoff = await reissueTapHandoff({
      clinicId: parsed.data.clinic_id,
      intentId,
      actorUserId: req.user?.id ?? null,
      expectedHandoffId: parsed.data.expected_handoff_id,
    });
    res.json({
      qr_url: handoff.qrUrl,
      handoff_id: handoff.handoffId,
      handoff_expires_at: handoff.expiresAt,
    });
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
});

/** POST /api/hub/recebe/tap/handoffs/claim */
export const postRecebeTapClaim = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
    token: z.string().min(16),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  if (!req.user?.id) throw new ValidationError('usuário autenticado é obrigatório');
  try {
    const claimed = await claimTapHandoff({
      clinicId: parsed.data.clinic_id,
      token: parsed.data.token,
      actorUserId: req.user.id,
    });
    res.json(claimed);
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
});

/** POST /api/hub/recebe/tap/handoffs/return — sinal fraco, não liquida */
export const postRecebeTapReturn = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
    handoff_id: z.string().uuid(),
    order_id: z.string().optional(),
    nsu: z.string().optional(),
    aut: z.string().optional(),
    card_brand: z.string().optional(),
    handle: z.string().optional(),
    merchant_document: z.string().optional(),
    warning: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  if (!req.user?.id) throw new ValidationError('usuário autenticado é obrigatório');
  try {
    const out = await recordTapReturn({
      clinicId: parsed.data.clinic_id,
      handoffId: parsed.data.handoff_id,
      actorUserId: req.user.id,
      payload: parsed.data,
    });
    res.json({
      allocated: false,
      handoff: {
        id: out.handoff.id,
        status: out.handoff.status,
        return_payload: out.handoff.return_payload,
      },
    });
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
});

/** POST /api/hub/recebe/tap/intents/:id/cancel */
export const postCancelRecebeTapIntent = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({ clinic_id: z.string().uuid() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  const intentId = String(req.params.id || '');
  if (!intentId) throw new ValidationError('id do intent é obrigatório');
  try {
    const out = await cancelTapIntent({
      clinicId: parsed.data.clinic_id,
      intentId,
      actorUserId: req.user?.id ?? null,
    });
    res.json({
      intent: publicIntent(out.intent as Record<string, unknown>),
      already: out.already,
    });
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
});

/** POST /api/hub/recebe/tap/intents/:id/confirm — única baixa do MVP */
export const postConfirmRecebeTapIntent = asyncHandler(async (req: Request, res: Response) => {
  const schema = z.object({
    clinic_id: z.string().uuid(),
    nsu: z.string().min(1),
    aut: z.string().optional().nullable(),
    amount_cents: z.number().int().positive().optional(),
    capture_method: z.enum(['credit_card', 'debit_card', 'credit', 'debit']).optional(),
    installments: z.number().int().min(1).max(12).optional(),
    handle: z.string().optional().nullable(),
    merchant_document: z.string().optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  const intentId = String(req.params.id || '');
  if (!intentId) throw new ValidationError('id do intent é obrigatório');
  try {
    const out = await confirmTapPayment({
      clinicId: parsed.data.clinic_id,
      intentId,
      nsu: parsed.data.nsu,
      aut: parsed.data.aut,
      amountCents: parsed.data.amount_cents,
      captureMethod: parsed.data.capture_method,
      installments: parsed.data.installments,
      handle: parsed.data.handle,
      merchantDocument: parsed.data.merchant_document,
      actorUserId: req.user?.id ?? null,
    });
    res.json(out);
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
});

/** POST /api/hub/recebe/tap/intents/:id/no-payment — operador conferiu que não houve pagamento */
export const postRecebeTapNoPayment = asyncHandler(async (req: Request, res: Response) => {
  const parsed = z
    .object({ clinic_id: z.string().uuid(), notes: z.string().min(5).max(500) })
    .safeParse(req.body);
  if (!parsed.success) throw new ValidationError('Informe a conferência, com pelo menos 5 caracteres');
  const intentId = String(req.params.id || '');
  if (!intentId) throw new ValidationError('id do intent é obrigatório');
  try {
    res.json(
      await confirmTapNoPayment({
        clinicId: parsed.data.clinic_id,
        intentId,
        notes: parsed.data.notes,
        actorUserId: req.user?.id ?? null,
      }),
    );
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
});

/** POST /api/hub/recebe/tap/intents/:id/external-refund — estorno feito no app InfinitePay */
export const postRecebeTapExternalRefund = asyncHandler(async (req: Request, res: Response) => {
  const parsed = z
    .object({ clinic_id: z.string().uuid(), notes: z.string().min(5).max(500) })
    .safeParse(req.body);
  if (!parsed.success) throw new ValidationError('Informe a evidência do estorno, com pelo menos 5 caracteres');
  const intentId = String(req.params.id || '');
  if (!intentId) throw new ValidationError('id do intent é obrigatório');
  try {
    const out = await reportTapExternalRefund({
      clinicId: parsed.data.clinic_id,
      intentId,
      notes: parsed.data.notes,
      actorUserId: req.user?.id ?? null,
    });
    res.json(out);
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
});

/**
 * POST /api/hub/recebe/comandas/:id/prepare-receivables
 * Fatura itens ainda não faturados, sem pagamento, antes de gerar link ou QR.
 */
export const postRecebePrepareComandaReceivables = asyncHandler(async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: z.string().uuid(),
      sale_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      sale_date_reason: z.string().trim().max(2000).optional().nullable(),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      grouping: z.enum(['all', 'by_pet']).optional(),
      tutor_items_group_index: z.number().int().min(0).optional().nullable(),
      force_new: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) throw new ValidationError('Dados inválidos para preparar a cobrança');
  const comandaId = z.string().uuid().safeParse(req.params.id);
  if (!comandaId.success) throw new ValidationError('id da comanda inválido');
  try {
    const { prepareComandaReceivablesForRecebe } = await import('./recebeComandaBillingService.js');
    const out = await prepareComandaReceivablesForRecebe({
      clinicId: parsed.data.clinic_id,
      comandaId: comandaId.data,
      actorUserId: req.user?.id ?? null,
      saleDate: parsed.data.sale_date,
      saleDateReason: parsed.data.sale_date_reason,
      dueDate: parsed.data.due_date,
      grouping: parsed.data.grouping,
      tutorItemsGroupIndex: parsed.data.tutor_items_group_index,
      forceNew: parsed.data.force_new,
    });
    res.json(out);
  } catch (e: unknown) {
    return sendRecebeError(res, e);
  }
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
    provider_order_id: intent.provider_order_id ?? intent.checkout_slug ?? null,
  };
}

void maskApiKeyLast4;
