import { Router } from 'express';
import { authenticateUser } from '../../../middleware/authMiddleware';
import { HUB_FISCAL_PERMISSIONS } from './contracts/permissions';
import {
  rejectFiscalMutationsInFoundation,
  requireFiscalFoundationAccess,
} from './fiscalMiddleware';
import {
  getHubFiscalCapabilities,
  getHubFiscalEligibilityPreview,
  getHubFiscalStatus,
  postHubFiscalNfseHomologSim,
} from './fiscalController';

const router = Router();

/**
 * Exceção estreita (Fatia 2): emissão NFS-e homologação em modo `sim` apenas.
 * Registrada ANTES do bloqueio geral de mutações. Sem Fatia 5 / sem persistência fiscal.
 */
router.post(
  '/homologation/nfse/issue-sim',
  authenticateUser,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.ISSUE }),
  postHubFiscalNfseHomologSim,
);

// Demais rotas: bloqueia métodos não-leitura (zero transmissão live / mutação estrutural)
router.use(rejectFiscalMutationsInFoundation);

router.get(
  '/status',
  authenticateUser,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalStatus,
);

router.get(
  '/capabilities',
  authenticateUser,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalCapabilities,
);

router.get(
  '/eligibility-preview',
  authenticateUser,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalEligibilityPreview,
);

export default router;
