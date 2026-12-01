import React from 'react';
import { Navigate } from 'react-router-dom';
import { usePermissions } from '@petimi/web-core';
import { HubSystemSettingsCatalog } from './HubSystemSettingsCatalog';
import { canAccessSettingsArea } from './hubSystemSettingsConfig';

/**
 * Índice do catálogo de Configurações do Sistema.
 */
const HubSystemSettingsHomePage: React.FC = () => {
  const { hasPermission, loading: permLoading } = usePermissions();

  if (permLoading) {
    return <p className="hub-clientes__muted">Carregando permissões…</p>;
  }

  if (!canAccessSettingsArea(hasPermission)) {
    return <Navigate to="/hub" replace />;
  }

  return (
    <div className="hub-config-home">
      <div className="hub-clientes__title-block hub-config-home__title">
        <h1 className="hub-clientes__title">Configurações do Sistema</h1>
        <p className="hub-clientes__subtitle">
          Ajuste serviços, clínica, pagamentos e módulos. Só aparecem as áreas liberadas para o seu
          perfil.
        </p>
      </div>
      <HubSystemSettingsCatalog hasPermission={hasPermission} />
    </div>
  );
};

export default HubSystemSettingsHomePage;
