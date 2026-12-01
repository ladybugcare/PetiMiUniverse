import React, { useMemo } from 'react';
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { usePermissions } from '@petimi/web-core';
import {
  HUB_SETTINGS_BASE,
  HUB_SETTINGS_CATEGORIES,
  getSettingsItemBySlug,
  settingItemAllowed,
} from './hubSystemSettingsConfig';

/**
 * Layout das páginas de detalhe: botão voltar + pill da categoria + guard de permissão.
 * O título/descrição ficam a cargo de cada página (intros existentes).
 */
const HubSystemSettingsDetailLayout: React.FC = () => {
  const { hasPermission, loading: permLoading } = usePermissions();
  const location = useLocation();

  const slug = useMemo(() => {
    const parts = location.pathname.replace(/\/+$/, '').split('/');
    return parts[parts.length - 1] || '';
  }, [location.pathname]);

  const item = getSettingsItemBySlug(slug);

  if (permLoading) {
    return <p className="hub-clientes__muted">Carregando permissões…</p>;
  }

  if (!item || !settingItemAllowed(hasPermission, item)) {
    return <Navigate to={HUB_SETTINGS_BASE} replace />;
  }

  return (
    <div className="hub-config-detail">
      <div className="hub-config-detail__nav">
        <Link to={HUB_SETTINGS_BASE} className="hub-config-detail__back">
          <ArrowLeft size={18} aria-hidden />
          Voltar ao catálogo
        </Link>
        <span
          className={`hub-config-detail__pill hub-config-detail__pill--${item.category}`}
        >
          {HUB_SETTINGS_CATEGORIES[item.category]}
        </span>
      </div>
      <Outlet />
    </div>
  );
};

export default HubSystemSettingsDetailLayout;
