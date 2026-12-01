import React from 'react';
import { Outlet } from 'react-router-dom';
import '../clientes/clientes.css';
import '../servicos/servicos-page.css';
import './hub-system-settings.css';

const HubSystemSettingsShell: React.FC = () => {
  return (
    <div className="hub-clientes hub-servicos-shell hub-config-shell">
      <Outlet />
    </div>
  );
};

export default HubSystemSettingsShell;
