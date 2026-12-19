import React from 'react';
import { Route, Routes } from 'react-router-dom';
import HubSystemSettingsShell from './HubSystemSettingsShell';
import HubSystemSettingsHomePage from './HubSystemSettingsHomePage';
import HubSystemSettingsDetailLayout from './HubSystemSettingsDetailLayout';
import HubServicosConfigPage from '../servicos/HubServicosConfigPage';
import HubMessageTemplatesPage from './HubMessageTemplatesPage';
import HubClinicalTermsPage from './HubClinicalTermsPage';
import HubServiceGroupChecklistsPage from './HubServiceGroupChecklistsPage';
import HubPaymentMethodsPage from './HubPaymentMethodsPage';
import HubRecebeSettingsPage from './HubRecebeSettingsPage';
import HubPrintSettingsPage from './HubPrintSettingsPage';
import HubGuardianCadastroSettingsPage from './HubGuardianCadastroSettingsPage';
import HubPickupSettingsPage from './HubPickupSettingsPage';
import HubResourcesSettingsPage from './HubResourcesSettingsPage';
import HubPartnerClinicsPage from './HubPartnerClinicsPage';
import HubBoardingSettingsPage from '../boarding/HubBoardingSettingsPage';

/**
 * Rotas aninhadas sob `/hub/configuracoes-sistema/*`.
 * Índice = catálogo; cada slug = detalhe com guard de permissão.
 */
const HubSystemSettingsRoutes: React.FC = () => {
  return (
    <Routes>
      <Route element={<HubSystemSettingsShell />}>
        <Route index element={<HubSystemSettingsHomePage />} />
        <Route element={<HubSystemSettingsDetailLayout />}>
          <Route path="servicos-funcoes" element={<HubServicosConfigPage />} />
          <Route path="recursos" element={<HubResourcesSettingsPage />} />
          <Route path="templates-mensagem" element={<HubMessageTemplatesPage />} />
          <Route path="termos-clinicos" element={<HubClinicalTermsPage />} />
          <Route path="checklists" element={<HubServiceGroupChecklistsPage />} />
          <Route path="formas-pagamento" element={<HubPaymentMethodsPage />} />
          <Route path="petmi-recebe" element={<HubRecebeSettingsPage />} />
          <Route path="cadastro-clientes" element={<HubGuardianCadastroSettingsPage />} />
          <Route path="impressao" element={<HubPrintSettingsPage />} />
          <Route path="clinicas-parceiras" element={<HubPartnerClinicsPage />} />
          <Route path="leva-e-traz" element={<HubPickupSettingsPage />} />
          <Route path="hotel-creche" element={<HubBoardingSettingsPage />} />
        </Route>
      </Route>
    </Routes>
  );
};

export default HubSystemSettingsRoutes;
