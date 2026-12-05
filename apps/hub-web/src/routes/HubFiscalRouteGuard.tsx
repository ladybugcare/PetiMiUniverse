import React, { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { usePermissions } from '@petimi/web-core';
import { HubLoading } from '@petimi/hub-ui';
import { useHubFiscalFeature } from '../hooks/useHubFiscalFeature';
import { applyHubSessionContext, hubSessionApi } from '../services/hubSessionApi';

type Props = {
  children: React.ReactNode;
};

/**
 * Guarda de rota fail-closed para `/hub/fiscal/*`.
 * Bloqueia acesso direto via URL quando a feature flag não está explicitamente
 * habilitada para a clínica ou quando o usuário não tem `hub.fiscal.read`.
 *
 * Se `hub_features` estiver ausente/desatualizado (ex.: API reiniciada após login),
 * tenta renovar `/api/hub/session/context` uma vez antes de redirecionar.
 */
const HubFiscalRouteGuard: React.FC<Props> = ({ children }) => {
  const fiscalFeature = useHubFiscalFeature();
  const { hasPermission, loading } = usePermissions();
  const [refreshState, setRefreshState] = useState<'idle' | 'loading' | 'done'>('idle');

  useEffect(() => {
    if (loading || fiscalFeature.enabled || refreshState !== 'idle') return;
    let cancelled = false;
    setRefreshState('loading');
    void (async () => {
      try {
        const ctx = await hubSessionApi.getContext();
        if (!cancelled) applyHubSessionContext(ctx);
      } catch {
        /* fail-closed abaixo */
      } finally {
        if (!cancelled) setRefreshState('done');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loading, fiscalFeature.enabled, refreshState]);

  if (loading || (refreshState === 'loading' && !fiscalFeature.enabled)) {
    return <HubLoading label="Verificando acesso ao módulo fiscal..." />;
  }

  if (!fiscalFeature.enabled || !hasPermission('hub.fiscal.read')) {
    return <Navigate to="/hub/financeiro" replace />;
  }

  return <>{children}</>;
};

export default HubFiscalRouteGuard;
