import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { publicBillingLinkLimiter } from '../../../middleware/rateLimiter';
import {
  postPublicInfinitePayRedirect,
  postPublicInfinitePayWebhook,
} from '../recebe/recebeController.js';
import {
  getPublicRecebeMercadoPagoOAuthCallback,
  postPublicRecebeMercadoPagoWebhook,
} from '../recebe/recebeMercadoPagoController.js';
import {
  claimPublicTapHandoff,
  previewPublicTapHandoff,
  recordPublicTapReturn,
} from '../recebe/recebeTapPublicService.js';

/** Rotas públicas Petmi Recebe / InfinitePay. Montado em `/api/public`. */
const router = Router();

router.post('/recebe/infinitepay/webhook', publicBillingLinkLimiter, postPublicInfinitePayWebhook);
router.get('/recebe/infinitepay/redirect', publicBillingLinkLimiter, postPublicInfinitePayRedirect);
router.post('/recebe/infinitepay/redirect', publicBillingLinkLimiter, postPublicInfinitePayRedirect);
router.get('/recebe/mercadopago/oauth/callback', publicBillingLinkLimiter, getPublicRecebeMercadoPagoOAuthCallback);
router.post('/recebe/mercadopago/webhook', publicBillingLinkLimiter, postPublicRecebeMercadoPagoWebhook);

function noStore(res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function sendPublicTapError(res: Response, e: unknown) {
  const err = e as Error & { status?: number; code?: string };
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  return res.status(status).json({
    error: status === 500 ? 'Não foi possível processar a solicitação InfiniteTap' : err.message,
    code: err.code,
  });
}

/** Consulta o QR sem consumir o token e sem exigir login. */
router.post('/recebe/tap/handoffs/preview', publicBillingLinkLimiter, async (req: Request, res: Response) => {
  noStore(res);
  const parsed = z.object({ token: z.string().min(16).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'QR InfiniteTap inválido' });
  try {
    return res.json(await previewPublicTapHandoff(parsed.data.token));
  } catch (e) {
    return sendPublicTapError(res, e);
  }
});

/** Claim explícito, vinculado ao dispositivo que abriu o InfinitePay. */
router.post('/recebe/tap/handoffs/claim', publicBillingLinkLimiter, async (req: Request, res: Response) => {
  noStore(res);
  const parsed = z
    .object({ token: z.string().min(16).max(200), device_key: z.string().min(32).max(200) })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Solicitação InfiniteTap inválida' });
  try {
    const claimed = await claimPublicTapHandoff({
      token: parsed.data.token,
      deviceKey: parsed.data.device_key,
    });
    return res.json(claimed);
  } catch (e) {
    return sendPublicTapError(res, e);
  }
});

/** Registra o retorno como sinal. Não confirma nem aloca o pagamento. */
router.post('/recebe/tap/handoffs/return', publicBillingLinkLimiter, async (req: Request, res: Response) => {
  noStore(res);
  const optional = z.string().max(120).optional();
  const parsed = z
    .object({
      handoff_id: z.string().uuid(),
      return_credential: z.string().max(200).optional(),
      order_id: optional,
      nsu: optional,
      aut: optional,
      card_brand: optional,
      handle: optional,
      merchant_document: optional,
      warning: optional,
      amount: optional,
      payment_method: optional,
      installments: optional,
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Retorno InfiniteTap inválido' });
  try {
    const { handoff_id, return_credential, ...payload } = parsed.data;
    const out = await recordPublicTapReturn({
      handoffId: handoff_id,
      credential: return_credential,
      payload,
    });
    return res.json(out);
  } catch (e) {
    return sendPublicTapError(res, e);
  }
});

export default router;
