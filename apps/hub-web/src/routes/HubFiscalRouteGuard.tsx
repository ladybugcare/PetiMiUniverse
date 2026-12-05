import React from 'react';
import { Navigate } from 'react-router-dom';
import { usePermissions } from '@petimi/web-core';
import { HubLoading } from '@petimi/hub-ui';
import { useHubFiscalFeature } from '../hooks/useHubFiscalFeature';

type Props = {
  children: React.ReactNode;
};

/**
 * Guarda de rota fail-closed para `/hub/fiscal/*`.
 * Bloqueia acesso direto via URL quando a feature flag não está explicitamente
 * habilitada para a clínica ou quando o usuário não tem `hub.fiscal.read`.
 */
const HubFiscalRouteGuard: React.FC<Props> = ({ children }) => {
  const fiscalFeature = useHubFiscalFeature();
  const { hasPermission, loading } = usePermissions();

  if (loading) {
    return <HubLoading label="Verificando acesso ao módulo fiscal..." />;
  }

  if (!fiscalFeature.enabled || !hasPermission('hub.fiscal.read')) {
    return <Navigate to="/hub/financeiro" replace />;
  }

  return <>{children}</>;
};

export default HubFiscalRouteGuard;
