import React from 'react';
import {
  Route,
  Navigate,
  Outlet,
  createBrowserRouter,
  createRoutesFromElements,
  RouterProvider,
  useSearchParams,
} from 'react-router-dom';
import { AuthProvider } from '@petimi/web-core';
import HubAuthListener from './components/HubAuthListener';
import {
  AlertProvider,
  HubGuardiansPage,
  HubGuardianDetailPage,
  HubPetsPage,
  HubPetDetailPage,
  HubPetWizardPage,
  HubEstoqueRoutes,
  HubServicosRoutes,
  HubSystemSettingsRoutes,
  HubStaffPage,
  HubAgendaPage,
  HubOrcamentosRoutes,
  HubClinicRoutes,
  HubGroomingRoutes,
  HubReceptionPage,
  HubBoardingRoutes,
  HubPickupRoutes,
  HubImpressoesRoutes,
  HubCaixaPage,
  HubComandaPage,
  HubComandaFinancePage,
  HubComandaReadyToSendPage,
  HubChargeBundleReadyToSendPage,
  HubFinanceiroPage,
  HubFiscalRoutes,
  HubDashboardPage,
  HubRelatoriosPage,
  HubSupportTicketsPage,
  HubRecebeTapBridgePage,
  HubRecebeTapReturnPage,
} from '@petimi/hub-ui';
import HubProtectedRoute from './routes/HubProtectedRoute';
import HubLoginPage from './pages/HubLoginPage';
import HubForgotPasswordPage from './pages/HubForgotPasswordPage';
import HubResetPasswordPage from './pages/HubResetPasswordPage';
import HubSignUpPage from './pages/HubSignUpPage';
import HubEmailConfirmedPage from './pages/HubEmailConfirmedPage';
import HubTermsOfServicePage from './pages/HubTermsOfServicePage';
import HubErrorBoundary from './components/HubErrorBoundary';
import HubAcceptInvitationPage from './pages/HubAcceptInvitationPage';
import HubAssistantOAuthConsentPage from './pages/HubAssistantOAuthConsentPage';
import HubAssistantIntegrationsPage from './pages/HubAssistantIntegrationsPage';
import HubInviteSignUpPage from './pages/HubInviteSignUpPage';
import HubClinicOnboardingPage from './pages/HubClinicOnboardingPage';
import HubAppShell from './components/HubAppShell';
import { HubUnitProvider } from './contexts/HubUnitContext';
import { HubCashSessionProvider } from './contexts/HubCashSessionContext';
import HubOnboardingGuard from './routes/HubOnboardingGuard';
import HubFiscalRouteGuard from './routes/HubFiscalRouteGuard';
import HubMeuPerfilPage from './pages/HubMeuPerfilPage';
import HubNotificationsPage from './pages/HubNotificationsPage';
import HubClinicaPerfilPage from './pages/HubClinicaPerfilPage';
import HubDesignSystemPage from './pages/HubDesignSystemPage';
import PublicQuotePage from './pages/PublicQuotePage';
import PublicClinicProfilePage from './pages/PublicClinicProfilePage';
import PublicBoardingCarePage from './pages/PublicBoardingCarePage';
import PublicComandaPage from './pages/PublicComandaPage';
import InfinitePayReturnPage from './pages/InfinitePayReturnPage';
import PublicChargeBundlePage from './pages/PublicChargeBundlePage';
import PublicPrescriptionPage from './pages/PublicPrescriptionPage';
import ValidatePrescriptionPage from './pages/ValidatePrescriptionPage';
import PublicExamOrderPage from './pages/PublicExamOrderPage';
import PublicSpecialistReferralPage from './pages/PublicSpecialistReferralPage';
import ValidateExamOrderPage from './pages/ValidateExamOrderPage';
import ValidateSpecialistReferralPage from './pages/ValidateSpecialistReferralPage';
import HubHomePage from './pages/HubHomePage';
import HubPlansPage from './pages/HubPlansPage';
import HubAssinaturaPage from './pages/HubAssinaturaPage';

/** Providers do hub autenticado — ficam fora do shell visual para o contexto sempre envolver o Outlet. */
function HubAuthenticatedLayout() {
  return (
    <HubUnitProvider>
      <HubCashSessionProvider>
        <HubAppShell />
      </HubCashSessionProvider>
    </HubUnitProvider>
  );
}

/** Layout raiz: AuthListener precisa estar sob o data router. */
function HubRootLayout() {
  return (
    <>
      <HubAuthListener />
      <Outlet />
    </>
  );
}

/** Data router — necessário para useBlocker (guard de saída do caixa). */
const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<HubRootLayout />}>
      <Route path="/meu-perfil" element={<Navigate to="/hub/meu-perfil" replace />} />
      <Route path="/login" element={<HubLoginPage />} />
      <Route path="/forgot-password" element={<HubForgotPasswordPage />} />
      <Route path="/reset-password" element={<HubResetPasswordPage />} />
      <Route path="/signup" element={<HubSignUpPage />} />
      <Route path="/accept-invitation" element={<HubAcceptInvitationPage />} />
      <Route path="/oauth/assistant/consent" element={<HubAssistantOAuthConsentPage />} />
      <Route path="/signup-convite" element={<HubInviteSignUpPage />} />
      <Route path="/email-confirmed" element={<HubEmailConfirmedPage />} />
      <Route path="/termos" element={<HubTermsOfServicePage />} />
      <Route path="/c/:slug" element={<PublicClinicProfilePage />} />
      <Route path="/orcamento/:token" element={<PublicQuotePage />} />
      <Route path="/cuidados-hospedagem/:token" element={<PublicBoardingCarePage />} />
      <Route path="/comanda/:token" element={<PublicComandaPage />} />
      <Route path="/cobranca/:token" element={<PublicChargeBundlePage />} />
      <Route path="/pagamentos/infinitepay/retorno" element={<InfinitePayReturnPage />} />
      <Route path="/receita/:token" element={<PublicPrescriptionPage />} />
      <Route path="/validar-receita" element={<ValidatePrescriptionPage />} />
      <Route path="/solicitacao-exame/:token" element={<PublicExamOrderPage />} />
      <Route path="/validar-exame" element={<ValidateExamOrderPage />} />
      <Route path="/encaminhamento/:token" element={<PublicSpecialistReferralPage />} />
      <Route path="/validar-encaminhamento" element={<ValidateSpecialistReferralPage />} />
      <Route
        path="/hub/recebe/tap/retorno"
        element={
          <HubProtectedRoute>
            <HubOnboardingGuard>
              <HubRecebeTapReturnPage />
            </HubOnboardingGuard>
          </HubProtectedRoute>
        }
      />
      <Route
        path="/hub/recebe/tap/:token"
        element={
          <HubProtectedRoute>
            <HubOnboardingGuard>
              <HubRecebeTapBridgePage />
            </HubOnboardingGuard>
          </HubProtectedRoute>
        }
      />
      <Route
        path="/hub/onboarding/clinica"
        element={
          <HubProtectedRoute>
            <HubClinicOnboardingPage />
          </HubProtectedRoute>
        }
      />
      <Route path="/hub/guardians" element={<Navigate to="/hub/clientes" replace />} />
      <Route path="/hub/service-types" element={<Navigate to="/hub/servicos" replace />} />
      <Route
        path="/hub"
        element={
          <HubProtectedRoute>
            <HubOnboardingGuard>
              <HubAuthenticatedLayout />
            </HubOnboardingGuard>
          </HubProtectedRoute>
        }
      >
        <Route index element={<Navigate to="clientes" replace />} />
        <Route path="dashboard" element={<HubDashboardPage />} />
        <Route path="appointments" element={<HubAgendaPage />} />
        <Route path="agenda" element={<LegacyHubAgendaRedirect />} />
        <Route path="clientes" element={<HubGuardiansPage />} />
        <Route path="clientes/:guardianId" element={<HubGuardianDetailPage />} />
        <Route path="pets/novo" element={<HubPetWizardPage />} />
        <Route path="pets/:petId/editar" element={<HubPetWizardPage />} />
        <Route path="pets/:petId" element={<HubPetDetailPage />} />
        <Route path="pets" element={<HubPetsPage />} />
        <Route path="financeiro" element={<HubFinanceiroPage />} />
        <Route path="financeiro/comanda/:id" element={<HubComandaFinancePage />} />
        <Route path="financeiro/comanda/:id/pronto-para-envio" element={<HubComandaReadyToSendPage />} />
        <Route path="financeiro/cobranca-lote/:bundleId/pronto-para-envio" element={<HubChargeBundleReadyToSendPage />} />
        <Route path="caixa" element={<HubCaixaPage />} />
        <Route path="caixa/comanda/:id" element={<HubComandaPage />} />
        <Route path="caixa/comanda/:id/pronto-para-envio" element={<HubComandaReadyToSendPage />} />
        <Route
          path="fiscal/*"
          element={
            <HubFiscalRouteGuard>
              <HubFiscalRoutes />
            </HubFiscalRouteGuard>
          }
        />
        <Route path="orcamentos/*" element={<HubOrcamentosRoutes />} />
        <Route path="servicos/*" element={<HubServicosRoutes />} />
        <Route path="clinica/*" element={<HubClinicRoutes />} />
        <Route path="hotel-creche/*" element={<HubBoardingRoutes />} />
        <Route path="banho-tosa/*" element={<HubGroomingRoutes />} />
        <Route path="recepcao" element={<HubReceptionPage />} />
        <Route path="leva-e-traz/*" element={<HubPickupRoutes />} />
        <Route path="impressoes/*" element={<HubImpressoesRoutes />} />
        <Route path="estoque/*" element={<HubEstoqueRoutes />} />
        <Route path="equipe" element={<HubStaffPage />} />
        <Route path="relatorios" element={<HubRelatoriosPage />} />
        <Route path="encounters" element={<Navigate to="/hub/clinica" replace />} />
        <Route path="notificacoes" element={<HubNotificationsPage />} />
        <Route path="suporte" element={<HubSupportTicketsPage />} />
        <Route path="meu-perfil" element={<HubMeuPerfilPage />} />
        <Route path="integracoes" element={<HubAssistantIntegrationsPage />} />
        <Route path="perfil-clinica" element={<HubClinicaPerfilPage />} />
        <Route path="design-system" element={<HubDesignSystemPage />} />
        <Route path="configuracoes-sistema/*" element={<HubSystemSettingsRoutes />} />
        <Route path="assinatura" element={<HubAssinaturaPage />} />
      </Route>
      <Route path="/planos" element={<HubPlansPage />} />
      <Route path="/" element={<HubHomePage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Route>,
  ),
  {
    future: {
      v7_relativeSplatPath: true,
    },
  },
);

/** Links/notificações antigas usavam /hub/agenda; a rota real é /hub/appointments. */
function LegacyHubAgendaRedirect() {
  const [searchParams] = useSearchParams();
  const q = searchParams.toString();
  return <Navigate to={`/hub/appointments${q ? `?${q}` : ''}`} replace />;
}

const App: React.FC = () => {
  return (
    <HubErrorBoundary>
      <AuthProvider>
        <AlertProvider>
          <RouterProvider router={router} />
        </AlertProvider>
      </AuthProvider>
    </HubErrorBoundary>
  );
};

export default App;
