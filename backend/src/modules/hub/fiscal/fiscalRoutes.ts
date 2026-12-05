import { Router } from 'express';
import { authenticateUser } from '../../../middleware/authMiddleware';
import { HUB_FISCAL_PERMISSIONS } from './contracts/permissions';
import {
  rejectFiscalMutationsInFoundation,
  requireFiscalFoundationAccess,
} from './fiscalMiddleware';
import {
  getHubFiscalCapabilities,
  getHubFiscalDocument,
  getHubFiscalDocumentArtifact,
  getHubFiscalEligibilityPreview,
  getHubFiscalHomologExportZip,
  getHubFiscalStatus,
  listHubFiscalDocuments,
  listHubFiscalEmitters,
  listHubFiscalEvents,
  listHubFiscalOperationalPendings,
  listHubFiscalUnitEmitterLinks,
  patchHubFiscalEmitterOnboarding,
  postHubFiscalEmitter,
  postHubFiscalHomologConfig,
  postHubFiscalNfceHomologSim,
  postHubFiscalNfseHomologCancel,
  postHubFiscalNfseHomologConsult,
  postHubFiscalNfseHomologLive,
  postHubFiscalNfseHomologRecover,
  postHubFiscalNfseHomologSim,
  postHubFiscalNfseHomologSubstitute,
  postHubFiscalUnitEmitterLink,
} from './fiscalController';

const router = Router();

const auth = authenticateUser;

/** Mutações / emissão homologação — registradas antes do bloqueio genérico. */
router.post(
  '/homologation/nfse/issue-sim',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.ISSUE }),
  postHubFiscalNfseHomologSim,
);

router.post(
  '/homologation/nfce/issue-sim',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.ISSUE }),
  postHubFiscalNfceHomologSim,
);

router.post(
  '/homologation/nfse/issue',
  auth,
  requireFiscalFoundationAccess({
    permission: HUB_FISCAL_PERMISSIONS.ISSUE,
    requireUnitId: true,
    requireExplicitEmitterLink: true,
  }),
  postHubFiscalNfseHomologLive,
);

router.post(
  '/homologation/nfse/:documentId/consult',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.ISSUE }),
  postHubFiscalNfseHomologConsult,
);

router.post(
  '/homologation/nfse/:documentId/recover',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.ISSUE }),
  postHubFiscalNfseHomologRecover,
);

router.post(
  '/homologation/nfse/:documentId/cancel',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CANCEL }),
  postHubFiscalNfseHomologCancel,
);

router.post(
  '/homologation/nfse/:documentId/substitute',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.ISSUE }),
  postHubFiscalNfseHomologSubstitute,
);

router.post(
  '/emitters',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalEmitter,
);

router.patch(
  '/emitters/:emitterId/onboarding',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  patchHubFiscalEmitterOnboarding,
);

/** Alias UI: POST homologation-ready */
router.post(
  '/emitters/:emitterId/homologation-ready',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  (req, _res, next) => {
    req.body = { ...(req.body ?? {}), status: 'homologation_ready' };
    next();
  },
  patchHubFiscalEmitterOnboarding,
);

router.post(
  '/unit-emitter-links',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG, requireUnitId: true }),
  postHubFiscalUnitEmitterLink,
);

/** Alias UI: /unit-links */
router.post(
  '/unit-links',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG, requireUnitId: true }),
  (req, _res, next) => {
    if (req.body?.emitter_id && !req.body?.fiscal_emitter_id) {
      req.body.fiscal_emitter_id = req.body.emitter_id;
    }
    next();
  },
  postHubFiscalUnitEmitterLink,
);

router.post(
  '/emitter-configs/homologation',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalHomologConfig,
);

router.use(rejectFiscalMutationsInFoundation);

router.get(
  '/status',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalStatus,
);

router.get(
  '/capabilities',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalCapabilities,
);

router.get(
  '/eligibility-preview',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalEligibilityPreview,
);

router.get(
  '/emitters',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  listHubFiscalEmitters,
);

router.get(
  '/unit-emitter-links',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  listHubFiscalUnitEmitterLinks,
);

router.get(
  '/documents',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  listHubFiscalDocuments,
);

router.get(
  '/events',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  listHubFiscalEvents,
);

router.get(
  '/pendings/operational',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  listHubFiscalOperationalPendings,
);

router.get(
  '/export/homolog-zip',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.EXPORT }),
  getHubFiscalHomologExportZip,
);

router.get(
  '/documents/:documentId',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalDocument,
);

router.get(
  '/documents/:documentId/artifacts/:kind',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalDocumentArtifact,
);

export default router;
