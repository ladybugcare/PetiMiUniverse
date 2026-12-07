import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import HubFiscalShell from './HubFiscalShell';
import HubFiscalOverviewPage from './HubFiscalOverviewPage';
import HubFiscalDocumentsPage from './HubFiscalDocumentsPage';
import HubFiscalPendingsPage from './HubFiscalPendingsPage';
import HubFiscalSettingsPage from './HubFiscalSettingsPage';
import HubFiscalOnboardingPage from './HubFiscalOnboardingPage';
import HubFiscalExportPage from './HubFiscalExportPage';
import HubFiscalEventsPage from './HubFiscalEventsPage';
import HubFiscalTaxCatalogPage from './HubFiscalTaxCatalogPage';

/**
 * Rotas aninhadas sob `/hub/fiscal/*` (parent define `path="fiscal/*"`).
 * Protegidas na camada de rota por feature flag fail-closed + RBAC `hub.fiscal.read`.
 */
const HubFiscalRoutes: React.FC = () => {
  return (
    <Routes>
      <Route element={<HubFiscalShell />}>
        <Route index element={<HubFiscalOverviewPage />} />
        <Route path="documentos" element={<HubFiscalDocumentsPage />} />
        <Route path="eventos" element={<HubFiscalEventsPage />} />
        <Route path="pendencias" element={<HubFiscalPendingsPage />} />
        <Route path="onboarding" element={<HubFiscalOnboardingPage />} />
        <Route path="configuracoes" element={<HubFiscalSettingsPage />} />
        <Route path="perfis" element={<HubFiscalTaxCatalogPage />} />
        <Route path="exportacao" element={<HubFiscalExportPage />} />
        <Route path="*" element={<Navigate to="/hub/fiscal" replace />} />
      </Route>
    </Routes>
  );
};

export default HubFiscalRoutes;
