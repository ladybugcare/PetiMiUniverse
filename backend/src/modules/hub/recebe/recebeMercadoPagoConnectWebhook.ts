import { createHmac, timingSafeEqual } from 'node:crypto';
import { readRecebeMercadoPagoAppConfig } from './recebeMercadoPagoAppConfig.js';

export function isValidRecebeMercadoPagoSignature(input: {
  signatureHeader: string | undefined;
  requestId: string | undefined;
  dataId: string | undefined;
  secret: string;
}): boolean {
  const header = input.signatureHeader?.trim();
  const dataId = input.dataId?.trim();
  if (!header || !dataId || !input.secret) return false;

  const parts = new Map<string, string>();
  for (const chunk of header.split(',')) {
    const eq = chunk.indexOf('=');
    if (eq <= 0) continue;
    parts.set(chunk.slice(0, eq).trim(), chunk.slice(eq + 1).trim());
  }
  const ts = parts.get('ts');
  const v1 = parts.get('v1');
  if (!ts || !v1 || !/^[0-9a-f]+$/i.test(v1)) return false;

  const id = /^[a-zA-Z0-9]+$/.test(dataId) ? dataId.toLowerCase() : dataId;
  const requestId = input.requestId?.trim() || '';
  const manifest = `id:${id};request-id:${requestId};ts:${ts};`;
  const expected = createHmac('sha256', input.secret).update(manifest).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(v1.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function readRecebeMercadoPagoWebhookSecret(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const billing = String(env.MERCADOPAGO_WEBHOOK_SECRET || '').trim();
  const recebe = String(env.HUB_RECEBE_MP_WEBHOOK_SECRET || '').trim();
  if (!recebe) {
    throw Object.assign(new Error('HUB_RECEBE_MP_WEBHOOK_SECRET ausente. O Recebe não usa o segredo do billing.'), {
      status: 503,
      code: 'RECEBE_MP_WEBHOOK_SECRET_MISSING',
    });
  }
  if (billing && billing === recebe) {
    throw Object.assign(new Error('O segredo de webhook do Recebe não pode ser o mesmo do billing SaaS'), {
      status: 503,
      code: 'RECEBE_MP_BILLING_FALLBACK_FORBIDDEN',
    });
  }
  return recebe;
}

export function parseRecebeMpConnectNotification(body: Record<string, unknown>): {
  action: string;
  userId: string;
  applicationId: string;
  type: string;
  notificationId: string;
  eventAt: string;
} | null {
  const type = String(body.type || '');
  if (type !== 'mp-connect') return null;
  const data = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : {};
  const notificationId = String(body.id || data.id || '').trim();
  const eventAt = String(body.date_created || body.sent || data.date_created || '').trim();
  return {
    type,
    action: String(body.action || ''),
    userId: String(body.user_id || data.user_id || ''),
    applicationId: String(body.application_id || ''),
    notificationId,
    eventAt,
  };
}

export function assertRecebeWebhookSecretConfigured(env: NodeJS.ProcessEnv = process.env): void {
  readRecebeMercadoPagoWebhookSecret(env);
  readRecebeMercadoPagoAppConfig(env);
}
