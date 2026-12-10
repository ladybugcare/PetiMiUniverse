// backend/src/routes/adminRoutes.ts
import express from 'express';
import { authenticateUser, verifyAdmin } from '../middleware/authMiddleware';
import { statsLimiter } from '../middleware/rateLimiter.js';

// Controllers de usuários
import { createAdmin } from '../controllers/admin/createAdmin';
import { createClinic } from '../controllers/admin/createClinic';
import { createVet } from '../controllers/admin/createVet';
import { createFreelancer } from '../controllers/admin/createFreelancer';
import { getAdmins } from '../controllers/admin/getAdmins';
import { getRecentSignups } from '../controllers/admin/getRecentSignups';

// Controllers de unidades
import { getPendingUnits } from '../controllers/units/getPendingUnits';
import { reviewUnit } from '../controllers/units/reviewUnit';
import { getAllActiveUnits } from '../controllers/adminController';

// Controllers de documentos
import { getVetDocument } from '../controllers/admin/getVetDocument';
import {
  getAdminClinicCommercialProposals,
  getAdminClinicSubscription,
  patchAdminClinicSubscription,
  postAdminClinicAccessGrant,
  postAdminClinicCommercialProposal,
  postAdminExtendClinicTrial,
} from '../controllers/admin/adminClinicSubscriptionController';
import {
  adminGetRecebeGrant,
  adminUpsertRecebeGrant,
} from '../modules/hub/recebe/recebeController.js';

// Controllers de relatórios admin
import { getAdminOverview, getAdminSpecialties, getAdminUsage } from '../controllers/adminReportsController';

const router = express.Router();

// Aplicar rate limiter mais permissivo para rotas GET de dashboard (não para POST/PATCH)
router.get('*', statsLimiter);

/**
 * ==============================================
 * 🔹 ADMIN USER MANAGEMENT
 * ==============================================
 */

// Criar nova clínica
router.post('/users/create/clinic', authenticateUser, createClinic);

// Criar novo veterinário
router.post('/users/create/vet', authenticateUser, createVet);

// Criar novo freelancer
router.post('/users/create/freelancer', authenticateUser, createFreelancer);

// Criar novo administrador
router.post('/users/create/admin', authenticateUser, createAdmin);

// Listar administradores
router.get('/users/admins', authenticateUser, getAdmins);

// Listar cadastros recentes (Hub + Shift)
router.get('/signups', authenticateUser, getRecentSignups);

/**
 * ==============================================
 * 🔹 CLINIC UNITS MANAGEMENT
 * ==============================================
 */

// Listar unidades pendentes de aprovação
router.get('/pending-units', authenticateUser, getPendingUnits);

// Listar todas as unidades ativas (aprovadas ou ativas)
router.get('/units', authenticateUser, getAllActiveUnits);

// Assinatura SaaS Hub (Beta / planos) por clínica
// SaaS billing / Fundador: autenticação + autorização de plataforma (verifyAdmin).
router.get(
  '/clinics/:clinicId/subscription',
  authenticateUser,
  verifyAdmin,
  getAdminClinicSubscription,
);
router.patch(
  '/clinics/:clinicId/subscription',
  authenticateUser,
  verifyAdmin,
  patchAdminClinicSubscription,
);
router.post(
  '/clinics/:clinicId/subscription/access-grant',
  authenticateUser,
  verifyAdmin,
  postAdminClinicAccessGrant,
);
router.get(
  '/clinics/:clinicId/subscription/proposals',
  authenticateUser,
  verifyAdmin,
  getAdminClinicCommercialProposals,
);
router.post(
  '/clinics/:clinicId/subscription/proposals',
  authenticateUser,
  verifyAdmin,
  postAdminClinicCommercialProposal,
);
router.post(
  '/clinics/:clinicId/subscription/extend-trial',
  authenticateUser,
  verifyAdmin,
  postAdminExtendClinicTrial,
);
router.get('/clinics/:clinicId/recebe', authenticateUser, verifyAdmin, adminGetRecebeGrant);
router.put('/clinics/:clinicId/recebe', authenticateUser, verifyAdmin, adminUpsertRecebeGrant);

// Aprovar ou rejeitar unidade
router.patch('/units/:id/review', authenticateUser, reviewUnit);

/**
 * ==============================================
 * 🔹 VET DOCUMENTS
 * ==============================================
 */

// Servir documento CRMV de veterinário (apenas para admins)
router.get('/vets/:vetId/document', authenticateUser, getVetDocument);

/**
 * ==============================================
 * 🔹 ADMIN REPORTS
 * ==============================================
 */

// Get admin overview reports
router.get('/reports/overview', authenticateUser, getAdminOverview);

// Get admin specialties reports
router.get('/reports/specialties', authenticateUser, getAdminSpecialties);

// Get admin usage reports
router.get('/reports/usage', authenticateUser, getAdminUsage);

export default router;
