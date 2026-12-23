import type { Request, Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../middleware/errorHandler.js';
import { ValidationError } from '../../../utils/errors.js';
import { createHttpRecebeMercadoPagoOAuthClient } from './recebeMercadoPagoOAuthClient.js';
import { createRecebeMercadoPagoConnectionService } from './recebeMercadoPagoConnectionService.js';
import { createSupabaseRecebeMercadoPagoStore } from './recebeMercadoPagoStore.js';
import {
  isValidRecebeMercadoPagoSignature,
  parseRecebeMpConnectNotification,
  readRecebeMercadoPagoWebhookSecret,
} from './recebeMercadoPagoConnectWebhook.js';
import { sanitizeRecebeMercadoPagoText } from './recebeMercadoPagoSanitize.js';

function clinicIdFrom(req: Request): string {
  const raw = req.body?.clinic_id || req.query?.clinic_id || req.params?.clinicId;
  if (!raw) throw new ValidationError('clinic_id é obrigatório');
  return String(raw);
}

function sendError(res: Response, error: unknown) {
  const err = error as Error & { status?: number; code?: string };
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  return res.status(status).json({
    error: sanitizeRecebeMercadoPagoText(status === 500 ? 'Não foi possível processar a conexão Mercado Pago' : err.message),
    code: err.code,
  });
}

function defaultService() {
  return createRecebeMercadoPagoConnectionService({
    store: createSupabaseRecebeMercadoPagoStore(),
    client: createHttpRecebeMercadoPagoOAuthClient(),
  });
}

function connectionService() {
  return createRecebeMercadoPagoConnectionService({
    store: createSupabaseRecebeMercadoPagoStore(),
    client: {
      async exchangeAuthorizationCode() {
        throw new Error('Cliente OAuth HTTP não é necessário nesta operação');
      },
      async refreshTokens() {
        throw new Error('Cliente OAuth HTTP não é necessário nesta operação');
      },
      async getCurrentUser() {
        throw new Error('Cliente OAuth HTTP não é necessário nesta operação');
      },
    },
  });
}

export async function getRecebeMercadoPagoPublicConnection(clinicId: string) {
  return connectionService().getPublicConnection(clinicId);
}

/** POST /api/hub/recebe/mercadopago/oauth/start */
export const postRecebeMercadoPagoOAuthStart = asyncHandler(async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: z.string().uuid(),
      unit_id: z.string().uuid().nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  if (!req.user?.id) throw new ValidationError('usuário autenticado é obrigatório');
  try {
    const out = await defaultService().startAuthorization({
      clinicId: parsed.data.clinic_id,
      actorUserId: req.user.id,
      unitId: parsed.data.unit_id,
    });
    res.json(out);
  } catch (error) {
    sendError(res, error);
  }
});

/** GET /api/hub/recebe/mercadopago/connection */
export const getRecebeMercadoPagoConnection = asyncHandler(async (req: Request, res: Response) => {
  const clinicId = clinicIdFrom(req);
  try {
    res.json({ connection: await connectionService().getPublicConnection(clinicId) });
  } catch (error) {
    sendError(res, error);
  }
});

/** POST /api/hub/recebe/mercadopago/deactivate */
export const postRecebeMercadoPagoDeactivate = asyncHandler(async (req: Request, res: Response) => {
  const parsed = z.object({ clinic_id: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  try {
    const connection = await connectionService().deactivateCharges(parsed.data.clinic_id);
    res.json({
      connection,
      note: 'Novas cobranças ficam bloqueadas. As credenciais seguem disponíveis para conciliar operações existentes.',
    });
  } catch (error) {
    sendError(res, error);
  }
});

/** POST /api/hub/recebe/mercadopago/disconnect */
export const postRecebeMercadoPagoDisconnect = asyncHandler(async (req: Request, res: Response) => {
  const parsed = z.object({ clinic_id: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  try {
    const connection = await connectionService().disconnectDefinitively(parsed.data.clinic_id);
    res.json({
      connection,
      remote_revocation: false,
      note: 'A desconexão definitiva remove os segredos OAuth de todas as versões e só ocorre sem operação financeira pendente. A documentação do Mercado Pago não descreve revogação iniciada pela aplicação.',
    });
  } catch (error) {
    sendError(res, error);
  }
});

/** GET /api/public/recebe/mercadopago/oauth/callback */
export const getPublicRecebeMercadoPagoOAuthCallback = asyncHandler(async (req: Request, res: Response) => {
  const hub = String(process.env.HUB_WEB_URL || '').replace(/\/$/, '');
  try {
    const connection = await defaultService().completeCallback({
      code: typeof req.query.code === 'string' ? req.query.code : null,
      state: typeof req.query.state === 'string' ? req.query.state : null,
      error: typeof req.query.error === 'string' ? req.query.error : null,
    });
    if (hub) {
      return res.redirect(
        `${hub}/hub/configuracoes-sistema/petmi-recebe?mp_oauth=ok&mp_status=${encodeURIComponent(connection.status)}`,
      );
    }
    return res.json({ connection });
  } catch (error) {
    const err = error as Error & { code?: string };
    const cancelled = String(req.query.error || '') === 'access_denied';
    if (hub) {
      const result = cancelled ? 'cancel' : 'error';
      return res.redirect(
        `${hub}/hub/configuracoes-sistema/petmi-recebe?mp_oauth=${result}&code=${encodeURIComponent(err.code || 'RECEBE_MP_OAUTH_CALLBACK_INVALID')}`,
      );
    }
    return sendError(res, error);
  }
});

/** POST /api/public/recebe/mercadopago/webhook — A2 trata só mp-connect. Pagamentos ficam para A6. */
export const postPublicRecebeMercadoPagoWebhook = asyncHandler(async (req: Request, res: Response) => {
  try {
    const secret = readRecebeMercadoPagoWebhookSecret();
    const dataId =
      (typeof req.query['data.id'] === 'string' && req.query['data.id']) ||
      String((req.body as { data?: { id?: string } })?.data?.id || '');
    const valid = isValidRecebeMercadoPagoSignature({
      signatureHeader: req.header('x-signature') || undefined,
      requestId: req.header('x-request-id') || undefined,
      dataId,
      secret,
    });
    if (!valid) {
      return res.status(401).json({ error: 'Assinatura do webhook Recebe inválida', code: 'RECEBE_MP_WEBHOOK_SIGNATURE' });
    }
    const notification = parseRecebeMpConnectNotification((req.body || {}) as Record<string, unknown>);
    if (!notification) {
      return res.status(200).json({ accepted: true, ignored: true, reason: 'payment_webhook_deferred_to_a6' });
    }
    if (notification.action === 'application.deauthorized' || notification.action === 'application.authorized') {
      const service = connectionService();
      const clinicId = await service.findClinicIdByMercadoPagoUser(notification.userId);
      if (clinicId) {
        await service.processConnectNotification({
          clinicId,
          notificationId: notification.notificationId,
          action: notification.action,
          userId: notification.userId,
          applicationId: notification.applicationId,
          eventAt: notification.eventAt,
        });
      }
    }
    return res.status(200).json({ accepted: true });
  } catch (error) {
    return sendError(res, error);
  }
});
