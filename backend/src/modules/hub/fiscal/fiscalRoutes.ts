import { Router } from 'express';
import { authenticateUser } from '../../../middleware/authMiddleware';
import { HUB_FISCAL_PERMISSIONS } from './contracts/permissions';
import {
  rejectFiscalMutationsInFoundation,
  requireFiscalFoundationAccess,
} from './fiscalMiddleware';
import {
  getHubFiscalCapabilities,
  getHubFiscalCatalogTaxResolve,
  getHubFiscalDocument,
  getHubFiscalDocumentArtifact,
  getHubFiscalEligibilityPreview,
  getHubFiscalHomologExportZip,
  getHubFiscalStatus,
  getHubFiscalTaxCatalogStatus,
  getHubFiscalTaxCoverage,
  listHubFiscalCatalogTaxLinks,
  listHubFiscalDocuments,
  listHubFiscalEmitters,
  listHubFiscalEvents,
  listHubFiscalOperationalPendings,
  listHubFiscalTaxProfiles,
  listHubFiscalTaxProfileVersions,
  listHubFiscalUnitEmitterLinks,
  patchHubFiscalEmitter,
  patchHubFiscalEmitterOnboarding,
  postHubFiscalCatalogTaxLink,
  postHubFiscalCatalogTaxLinksBatch,
  postHubFiscalDocumentPlan,
  postHubFiscalEmitter,
  postHubFiscalHomologConfig,
  listHubFiscalEmitterConfigs,
  postHubFiscalEmitterConfigApprove,
  postHubFiscalNfseHomologCancel,
  postHubFiscalNfseHomologConsult,
  postHubFiscalNfseHomologLive,
  postHubFiscalNfseHomologRecover,
  postHubFiscalNfseHomologRecoverEvent,
  postHubFiscalHomologSimulate,
  postHubFiscalNfseHomologSubstitute,
  deleteHubFiscalTaxProfile,
  patchHubFiscalTaxProfileDraftVersion,
  postHubFiscalTaxProfile,
  postHubFiscalTaxProfileVersion,
  postHubFiscalTaxProfileVersionApprove,
  postHubFiscalUnitEmitterLink,
} from './fiscalController';

const router = Router();

const auth = authenticateUser;

/** Mutações / emissão homologação — registradas antes do bloqueio genérico. */
for (const path of [
  '/homologation/simulate',
  '/homologation/nfse/issue-sim',
  '/homologation/nfce/issue-sim',
]) {
  router.post(
    path,
    auth,
    requireFiscalFoundationAccess({
      permission: HUB_FISCAL_PERMISSIONS.ISSUE,
      requireUnitId: true,
      requireExplicitEmitterLink: true,
    }),
    postHubFiscalHomologSimulate,
  );
}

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
  requireFiscalFoundationAccess({
    permission: HUB_FISCAL_PERMISSIONS.ISSUE,
    requireUnitId: true,
  }),
  postHubFiscalNfseHomologConsult,
);

router.post(
  '/homologation/nfse/:documentId/recover',
  auth,
  requireFiscalFoundationAccess({
    permission: HUB_FISCAL_PERMISSIONS.ISSUE,
    requireUnitId: true,
  }),
  postHubFiscalNfseHomologRecover,
);

router.post(
  '/homologation/nfse/:documentId/cancel',
  auth,
  requireFiscalFoundationAccess({
    permission: HUB_FISCAL_PERMISSIONS.CANCEL,
    requireUnitId: true,
  }),
  postHubFiscalNfseHomologCancel,
);

router.post(
  '/homologation/nfse/:documentId/substitute',
  auth,
  requireFiscalFoundationAccess({
    permission: HUB_FISCAL_PERMISSIONS.ISSUE,
    requireUnitId: true,
  }),
  postHubFiscalNfseHomologSubstitute,
);

router.post(
  '/homologation/nfse/:documentId/recover-event',
  auth,
  requireFiscalFoundationAccess({
    permission: HUB_FISCAL_PERMISSIONS.ISSUE,
    requireUnitId: true,
  }),
  postHubFiscalNfseHomologRecoverEvent,
);

router.post(
  '/emitters',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalEmitter,
);

router.patch(
  '/emitters/:emitterId',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  patchHubFiscalEmitter,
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

router.get(
  '/emitter-configs',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  listHubFiscalEmitterConfigs,
);

router.post(
  '/emitter-configs/:configId/approve',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalEmitterConfigApprove,
);

router.post(
  '/emitter-configs/homologation',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalHomologConfig,
);

/** G-02: perfis / vínculos / lote / planejamento (antes do bloqueio genérico). */
router.post(
  '/tax-profiles',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalTaxProfile,
);

router.post(
  '/tax-profiles/:profileId/versions',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalTaxProfileVersion,
);

router.post(
  '/tax-profiles/:profileId/versions/:versionId/approve',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalTaxProfileVersionApprove,
);

router.patch(
  '/tax-profiles/:profileId/versions/:versionId',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  patchHubFiscalTaxProfileDraftVersion,
);

router.delete(
  '/tax-profiles/:profileId',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  deleteHubFiscalTaxProfile,
);

router.post(
  '/catalog-tax-links',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalCatalogTaxLink,
);

router.post(
  '/catalog-tax-links/batch',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.CONFIG }),
  postHubFiscalCatalogTaxLinksBatch,
);

router.post(
  '/document-plan',
  auth,
  requireFiscalFoundationAccess({
    permission: HUB_FISCAL_PERMISSIONS.ISSUE,
    requireUnitId: true,
    requireExplicitEmitterLink: true,
  }),
  postHubFiscalDocumentPlan,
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
  '/tax-profiles',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  listHubFiscalTaxProfiles,
);

router.get(
  '/tax-profiles/:profileId/versions',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  listHubFiscalTaxProfileVersions,
);

/** Perfil tributário do catálogo — somente leitura (Fatia 5 bloqueada). */
router.get(
  '/catalog-tax-resolve',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalCatalogTaxResolve,
);

router.get(
  '/tax-coverage',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalTaxCoverage,
);

router.get(
  '/tax-catalog-status',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  getHubFiscalTaxCatalogStatus,
);

router.get(
  '/catalog-tax-links',
  auth,
  requireFiscalFoundationAccess({ permission: HUB_FISCAL_PERMISSIONS.READ }),
  listHubFiscalCatalogTaxLinks,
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
