import React from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import HubClinicSubnav from './HubClinicSubnav';
import '../clientes/clientes.css';
import './clinica-page.css';

/** Tela de um atendimento: /hub/clinica/atendimentos/:encounterId. Ela já tem “Voltar ao consultório”. */
export function isClinicalEncounterDetailPath(pathname: string): boolean {
  return /^\/hub\/clinica\/atendimentos\/[^/]+\/?$/.test(pathname);
}

/**
 * Casco único da Clínica: abas Consultório (operação do dia) e Prontuários (arquivo).
 * Na tela de um atendimento as abas ficam ocultas, porque o retorno já está no link “Voltar ao consultório”.
 */
const HubClinicShell: React.FC = () => {
  const { pathname } = useLocation();
  const hideTabs = isClinicalEncounterDetailPath(pathname);

  return (
    <div className="hub-clinic-page hub-clientes">
      <div className={`hub-clinic-shell${hideTabs ? '' : ' hub-clinic-shell--tabs'}`}>
        {hideTabs ? null : <HubClinicSubnav />}
        <div className="hub-clinic-shell__main">
          <Outlet />
        </div>
      </div>
    </div>
  );
};

export default HubClinicShell;
