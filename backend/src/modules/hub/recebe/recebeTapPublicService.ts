import { createHmac, timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from '../../../config/supabase.js';
import { getClinicInfinitePayConfig, type ProviderPublicConfig } from './recebeConfigService.js';
import { assertRecebeCreateAccess } from './recebeEntitlements.js';
import { isRecebeTapFeatureEnabled } from './recebeTapFeatureFlag.js';
import {
  buildInfiniteTapDeeplink,
  buildTapReturnUrl,
  hashTapToken,
  sanitizeTapReturnPayload,
  type TapPaymentMethod,
} from './recebeTapLogic.js';

/** Retorno tardio ainda pode ser registrado como sinal, sem iniciar nova cobrança. */
export const TAP_RETURN_GRACE_MS = 24 * 60 * 60 * 1000;

const META_DEVICE = '_device_key_hash';
const META_RETURN = '_return_credential_hash';
const META_CONFLICTS = '_return_conflicts';
const META_RETURN_EXPIRES = '_return_expires_at';

type HandoffRow = Record<string, unknown>;

function httpError(message: string, status: number, code?: string) {
  return Object.assign(new Error(message), { status, code });
}

function payloadOf(row: HandoffRow): Record<string, unknown> {
  const raw = row.return_payload;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function returnSecret(): string {
  const raw = process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK || '';
  if (raw.length < 32) {
    throw httpError('Credencial de retorno InfiniteTap indisponível', 503, 'TAP_RETURN_SECRET_UNAVAILABLE');
  }
  return raw;
}

/** Credencial só de retorno, derivada do handoff. Não serve para claim. */
export function deriveTapReturnCredential(handoffId: string): string {
  return createHmac('sha256', returnSecret()).update(`tap-return-v1:${handoffId}`).digest('base64url');
}

export function publicTapReturnPayload(payload: unknown): Record<string, unknown> {
  const source =
    payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key.startsWith('_')) continue;
    out[key] = value;
  }
  if (Array.isArray(source[META_CONFLICTS]) && source[META_CONFLICTS].length) {
    out.return_conflicts = (source[META_CONFLICTS] as unknown[]).map((item) => {
      if (!item || typeof item !== 'object') return item;
      const copy = { ...(item as Record<string, unknown>) };
      return maskDocumentFields(copy);
    });
    out.has_return_conflict = true;
  }
  return maskDocumentFields(out);
}

export function maskDocumentFields(input: Record<string, unknown>): Record<string, unknown> {
  const out = { ...input };
  if (typeof out.merchant_document === 'string' && out.merchant_document) {
    const digits = out.merchant_document.replace(/\D/g, '');
    out.merchant_document = digits.length > 4 ? `***${digits.slice(-4)}` : '***';
  }
  if (out.payload && typeof out.payload === 'object' && !Array.isArray(out.payload)) {
    out.payload = maskDocumentFields(out.payload as Record<string, unknown>);
  }
  return out;
}

async function assertPublicTapClinic(clinicId: string) {
  if (!isRecebeTapFeatureEnabled()) {
    throw httpError('InfiniteTap desabilitado neste ambiente', 403, 'RECEBE_TAP_FLAG_DISABLED');
  }
  await assertRecebeCreateAccess(clinicId);
  const config = await getClinicInfinitePayConfig(clinicId);
  const pc = (config?.public_config || {}) as ProviderPublicConfig;
  if (!config || config.status !== 'ready' || pc.infinite_tap_enabled !== true) {
    throw httpError('Canal de aproximação desligado nesta clínica', 403, 'RECEBE_TAP_DISABLED');
  }
}

async function loadHandoffByToken(token: string): Promise<HandoffRow | null> {
  if (!token || token.length < 16 || token.length > 200) return null;
  const { data, error } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('*')
    .eq('token_hash', hashTapToken(token))
    .maybeSingle();
  if (error) throw error;
  return (data as HandoffRow | null) ?? null;
}

async function loadIntent(handoff: HandoffRow) {
  const { data, error } = await supabaseAdmin
    .from('hub_payment_intents')
    .select('id, clinic_id, channel, status, amount_cents, order_nsu, request_payload, valid_until')
    .eq('id', String(handoff.intent_id))
    .eq('clinic_id', String(handoff.clinic_id))
    .maybeSingle();
  if (error) throw error;
  return data as HandoffRow | null;
}

function chargeSummary(intent: HandoffRow) {
  const payload = (intent.request_payload || {}) as Record<string, unknown>;
  const paymentMethod: TapPaymentMethod = String(payload.payment_method || 'credit') === 'debit' ? 'debit' : 'credit';
  return {
    amount_cents: Number(intent.amount_cents),
    payment_method: paymentMethod,
    installments: paymentMethod === 'debit' ? 1 : Number(payload.installments || 1),
    payload,
  };
}

function buildDeeplink(handoff: HandoffRow, intent: HandoffRow, returnCredential: string | null) {
  const summary = chargeSummary(intent);
  return buildInfiniteTapDeeplink({
    amountCents: summary.amount_cents,
    paymentMethod: summary.payment_method,
    installments: summary.installments,
    orderId: String(intent.order_nsu),
    resultUrl: buildTapReturnUrl(String(handoff.id), process.env, returnCredential),
    handle: summary.payload.handle != null ? String(summary.payload.handle) : null,
    docNumber: summary.payload.doc_number != null ? String(summary.payload.doc_number) : null,
  });
}

function publicCharge(handoff: HandoffRow, intent: HandoffRow) {
  const summary = chargeSummary(intent);
  return {
    handoff_id: String(handoff.id),
    status: String(handoff.status),
    expires_at: String(handoff.expires_at),
    amount_cents: summary.amount_cents,
    payment_method: summary.payment_method,
    installments: summary.installments,
  };
}

function deviceMatches(handoff: HandoffRow, deviceKey: string | null | undefined): boolean {
  const stored = payloadOf(handoff)[META_DEVICE];
  if (typeof stored !== 'string' || !deviceKey) return false;
  return safeEqual(stored, hashTapToken(deviceKey));
}

async function claimedResponse(handoff: HandoffRow, intent: HandoffRow, recovered: boolean) {
  const meta = payloadOf(handoff);
  const credential = typeof meta[META_RETURN] === 'string' ? deriveTapReturnCredential(String(handoff.id)) : null;
  if (credential && !safeEqual(hashTapToken(credential), String(meta[META_RETURN]))) {
    throw httpError('Não foi possível recuperar o retorno desta cobrança', 409, 'TAP_RETURN_CREDENTIAL');
  }
  return {
    ...publicCharge(handoff, intent),
    deeplink: buildDeeplink(handoff, intent, credential),
    recovered,
  };
}

/** Consulta sem consumir o token. */
export async function previewPublicTapHandoff(token: string) {
  const handoff = await loadHandoffByToken(token);
  if (!handoff) throw httpError('Solicitação InfiniteTap não encontrada', 404);
  await assertPublicTapClinic(String(handoff.clinic_id));
  const intent = await loadIntent(handoff);
  if (!intent || String(intent.channel) !== 'infinite_tap') {
    throw httpError('Cobrança InfiniteTap não encontrada', 404);
  }
  const expired = new Date(String(handoff.expires_at)).getTime() <= Date.now();
  return {
    ...publicCharge(handoff, intent),
    expired: expired && String(handoff.status) === 'pending',
    intent_open: String(intent.status) === 'open',
  };
}

/**
 * Claim público iniciado por ação explícita.
 * O mesmo dispositivo pode repetir a chamada e recuperar o link.
 */
export async function claimPublicTapHandoff(opts: { token: string; deviceKey: string }) {
  const deviceKey = String(opts.deviceKey || '');
  if (deviceKey.length < 32 || deviceKey.length > 200) {
    throw httpError('Identificação do dispositivo inválida', 400, 'TAP_DEVICE_KEY');
  }
  const handoff = await loadHandoffByToken(opts.token);
  if (!handoff) throw httpError('Solicitação InfiniteTap não encontrada', 404);
  const clinicId = String(handoff.clinic_id);
  await assertPublicTapClinic(clinicId);
  const intent = await loadIntent(handoff);
  if (!intent || String(intent.channel) !== 'infinite_tap') {
    throw httpError('Cobrança InfiniteTap não encontrada', 404);
  }

  const status = String(handoff.status);
  if (status === 'claimed' || status === 'returned') {
    if (deviceMatches(handoff, deviceKey)) return claimedResponse(handoff, intent, true);
    throw httpError('QR InfiniteTap já foi usado', 409, 'TAP_HANDOFF_CLAIMED');
  }
  if (status !== 'pending') {
    throw httpError(
      status === 'expired' ? 'QR InfiniteTap expirado' : 'QR InfiniteTap não está disponível',
      status === 'expired' ? 410 : 409,
      status === 'expired' ? 'TAP_HANDOFF_EXPIRED' : 'TAP_HANDOFF_UNAVAILABLE',
    );
  }
  if (new Date(String(handoff.expires_at)).getTime() <= Date.now()) {
    await supabaseAdmin
      .from('hub_payment_tap_handoffs')
      .update({ status: 'expired', updated_at: new Date().toISOString() })
      .eq('id', handoff.id)
      .eq('clinic_id', clinicId)
      .eq('status', 'pending');
    throw httpError('QR InfiniteTap expirado', 410, 'TAP_HANDOFF_EXPIRED');
  }
  if (String(intent.status) !== 'open' || new Date(String(intent.valid_until)).getTime() <= Date.now()) {
    throw httpError('Cobrança InfiniteTap não está aberta', 409, 'TAP_INTENT_CLOSED');
  }

  const returnCredential = deriveTapReturnCredential(String(handoff.id));
  const now = new Date();
  const nextPayload = {
    ...payloadOf(handoff),
    [META_DEVICE]: hashTapToken(deviceKey),
    [META_RETURN]: hashTapToken(returnCredential),
    [META_RETURN_EXPIRES]: new Date(now.getTime() + TAP_RETURN_GRACE_MS).toISOString(),
  };

  const { data: claimed, error } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .update({
      status: 'claimed',
      claimed_at: now.toISOString(),
      return_payload: nextPayload,
      updated_at: now.toISOString(),
    })
    .eq('id', handoff.id)
    .eq('clinic_id', clinicId)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!claimed) {
    const current = await loadHandoffByToken(opts.token);
    if (current && deviceMatches(current, deviceKey) && ['claimed', 'returned'].includes(String(current.status))) {
      return claimedResponse(current, intent, true);
    }
    throw httpError('QR InfiniteTap já foi usado', 409, 'TAP_HANDOFF_CLAIMED');
  }
  return claimedResponse(claimed as HandoffRow, intent, false);
}

async function loadHandoffById(handoffId: string): Promise<HandoffRow | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(handoffId)) return null;
  const { data, error } = await supabaseAdmin
    .from('hub_payment_tap_handoffs')
    .select('*')
    .eq('id', handoffId)
    .maybeSingle();
  if (error) throw error;
  return (data as HandoffRow | null) ?? null;
}

function authorizeReturn(handoff: HandoffRow, credential: string | null | undefined) {
  const stored = payloadOf(handoff)[META_RETURN];
  if (typeof stored === 'string') {
    if (!credential || !safeEqual(hashTapToken(credential), stored)) {
      throw httpError('Credencial de retorno InfiniteTap inválida', 403, 'TAP_RETURN_CREDENTIAL');
    }
    const expires = payloadOf(handoff)[META_RETURN_EXPIRES];
    if (typeof expires === 'string' && new Date(expires).getTime() <= Date.now()) {
      throw httpError('Credencial de retorno InfiniteTap expirada', 410, 'TAP_RETURN_EXPIRED');
    }
    return;
  }
  // Handoffs criados antes da credencial de retorno usam o identificador imprevisível da URL antiga.
  if (!handoff.claimed_at && !['claimed', 'returned'].includes(String(handoff.status))) {
    throw httpError('Handoff InfiniteTap não está apto para retorno', 409, 'TAP_RETURN_NOT_CLAIMED');
  }
  const createdAt = new Date(String(handoff.created_at || '')).getTime();
  const cutoff = legacyCompatibilityCutoff().getTime();
  if (Number.isFinite(createdAt) && createdAt > cutoff) {
    throw httpError('Este retorno exige a credencial de retorno', 403, 'TAP_RETURN_CREDENTIAL');
  }
  const base = handoff.claimed_at
    ? new Date(String(handoff.claimed_at)).getTime()
    : new Date(String(handoff.created_at || '')).getTime();
  if (Number.isFinite(base) && base + TAP_LEGACY_RETURN_WINDOW_MS <= Date.now()) {
    throw httpError(
      'O prazo de compatibilidade deste retorno terminou. O caixa pode informar o NSU manualmente.',
      410,
      'TAP_RETURN_EXPIRED',
    );
  }
}

/** Handoffs antigos sem credencial aceitam retorno por até 24 horas após o uso, o mesmo prazo da credencial rt. */
export const TAP_LEGACY_RETURN_WINDOW_MS = TAP_RETURN_GRACE_MS;

/**
 * Handoffs criados depois deste instante precisam da credencial rt.
 * O valor padrão cobre os handoffs emitidos pela versão publicada antes desta mudança.
 */
export function legacyCompatibilityCutoff(env: NodeJS.ProcessEnv = process.env): Date {
  const configured = String(env.HUB_RECEBE_TAP_LEGACY_RETURN_UNTIL || '').trim();
  if (configured) {
    const parsed = new Date(configured);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return new Date('2026-12-31T23:59:59.000Z');
}

function receivedFields(payload: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(sanitizeTapReturnPayload(payload))) out[key] = value;
  return out;
}

function mergeReturn(
  stored: Record<string, unknown>,
  incoming: Record<string, string>,
): { next: Record<string, unknown>; conflict: boolean; changed: boolean } {
  const next = { ...stored };
  const differences: Record<string, string> = {};
  let changed = false;
  for (const [key, value] of Object.entries(incoming)) {
    const current = stored[key];
    if (current == null || current === '') {
      next[key] = value;
      changed = true;
    } else if (String(current) !== value) {
      differences[key] = value;
    }
  }
  const conflict = Object.keys(differences).length > 0;
  if (conflict) {
    const previous = Array.isArray(stored[META_CONFLICTS]) ? [...(stored[META_CONFLICTS] as unknown[])] : [];
    const duplicate = previous.some((item) => {
      if (!item || typeof item !== 'object') return false;
      return JSON.stringify((item as Record<string, unknown>).payload) === JSON.stringify(differences);
    });
    if (!duplicate) {
      previous.push({ received_at: new Date().toISOString(), payload: differences });
      next[META_CONFLICTS] = previous.slice(-10);
      changed = true;
    }
  }
  return { next, conflict, changed };
}

export async function recordPublicTapReturn(opts: {
  handoffId: string;
  credential?: string | null;
  payload: Record<string, unknown>;
  /** Somente a rota autenticada, depois de validar clínica e operador. */
  authenticatedClinicId?: string;
}) {
  const handoff = await loadHandoffById(opts.handoffId);
  if (!handoff) throw httpError('Solicitação InfiniteTap não encontrada', 404);
  if (opts.authenticatedClinicId) {
    if (String(handoff.clinic_id) !== opts.authenticatedClinicId) {
      throw httpError('Solicitação InfiniteTap de outra clínica', 403, 'TAP_HANDOFF_CLINIC');
    }
  } else {
    authorizeReturn(handoff, opts.credential);
  }

  const status = String(handoff.status);
  const started = Boolean(handoff.claimed_at) || ['claimed', 'returned'].includes(status);
  if (!started || status === 'pending') {
    throw httpError('Handoff InfiniteTap não está apto para retorno', 409, 'TAP_RETURN_NOT_CLAIMED');
  }
  if (handoff.claimed_at) {
    const claimedAt = new Date(String(handoff.claimed_at)).getTime();
    const credentialExpiry = payloadOf(handoff)[META_RETURN_EXPIRES];
    const limit =
      typeof credentialExpiry === 'string'
        ? new Date(credentialExpiry).getTime()
        : claimedAt + TAP_RETURN_GRACE_MS;
    if (Number.isFinite(limit) && limit <= Date.now() && typeof payloadOf(handoff)[META_RETURN] !== 'string') {
      throw httpError('Prazo para registrar o retorno InfiniteTap expirou', 410, 'TAP_RETURN_EXPIRED');
    }
  }

  const incoming = receivedFields(opts.payload);
  let current = handoff;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const stored = payloadOf(current);
    const merged = mergeReturn(stored, incoming);
    const nextStatus = ['cancelled', 'expired'].includes(String(current.status)) ? String(current.status) : 'returned';
    if (!merged.changed && String(current.status) === nextStatus) {
      return { persisted: true as const, allocated: false as const, idempotent: true, conflict: merged.conflict };
    }
    const { data: updated, error } = await supabaseAdmin
      .from('hub_payment_tap_handoffs')
      .update({
        status: nextStatus,
        return_payload: merged.next,
        updated_at: new Date().toISOString(),
      })
      .eq('id', current.id)
      .eq('clinic_id', current.clinic_id)
      .eq('updated_at', current.updated_at)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (updated) {
      const visible = maskDocumentFields(incoming);
      if (merged.changed) {
        await supabaseAdmin.from('hub_payment_intent_events').insert({
          clinic_id: current.clinic_id,
          intent_id: current.intent_id,
          event_type: merged.conflict ? 'tap_return_conflict' : 'tap_return_received',
          details_sanitized: {
            ...visible,
            allocated: false,
            conflict: merged.conflict,
          },
        });
        if (!merged.conflict) {
          try {
            const { enqueueRecebeInbox } = await import('./recebeInbox.js');
            await enqueueRecebeInbox({
              source: 'tap_return',
              clinicId: String(current.clinic_id),
              eventType: 'tap_return',
              payload: {
                ...visible,
                order_nsu: incoming.order_id || null,
                transaction_nsu: incoming.nsu || null,
                handoff_id: current.id,
                intent_id: current.intent_id,
              },
            });
          } catch {
            /* inbox é auditoria; o retorno visual não depende dela */
          }
        }
      }
      return { persisted: true as const, allocated: false as const, idempotent: false, conflict: merged.conflict };
    }
    const again = await loadHandoffById(opts.handoffId);
    if (!again) throw httpError('Solicitação InfiniteTap não encontrada', 404);
    current = again;
  }
  throw httpError('Não foi possível registrar o retorno. Tente novamente.', 409, 'TAP_RETURN_CONCURRENT');
}