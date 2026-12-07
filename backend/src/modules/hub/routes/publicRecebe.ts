import { Router } from 'express';
import { publicBillingLinkLimiter } from '../../../middleware/rateLimiter';
import {
  postPublicInfinitePayRedirect,
  postPublicInfinitePayWebhook,
} from '../recebe/recebeController.js';

/** Rotas públicas Petmi Recebe / InfinitePay. Montado em `/api/public`. */
const router = Router();

router.post('/recebe/infinitepay/webhook', publicBillingLinkLimiter, postPublicInfinitePayWebhook);
router.get('/recebe/infinitepay/redirect', publicBillingLinkLimiter, postPublicInfinitePayRedirect);
router.post('/recebe/infinitepay/redirect', publicBillingLinkLimiter, postPublicInfinitePayRedirect);

export default router;
