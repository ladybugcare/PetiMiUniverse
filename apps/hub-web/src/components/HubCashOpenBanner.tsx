import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Wallet } from 'lucide-react';
import { usePermissions } from '@petimi/web-core';
import { useHubCashSession } from '../contexts/HubCashSessionContext';
import { isClinicalEncounterPage } from '../utils/clinicalEncounterRoute';

/**
 * Banner persistente que aparece em qualquer tela (exceto /hub/caixa*)
 * quando o caixa está aberto de um dia anterior OU há itens sem cobrança.
 * Só para quem opera caixa — veterinário não vê atalho financeiro.
 */
const HubCashOpenBanner: React.FC = () => {
  const { isOpen, isPreviousDay, pendingBillingCount, openedAt } = useHubCashSession();
  const { pathname } = useLocation();
  const { hasPermission } = usePermissions();
  const canOperateCaixa =
    hasPermission('hub.cash.session') || hasPermission('hub.receivables.create');

  const showBanner =
    canOperateCaixa &&
    isOpen &&
    (isPreviousDay || pendingBillingCount > 0) &&
    !pathname.startsWith('/hub/caixa') &&
    !pathname.startsWith('/hub/impressoes') &&
    !isClinicalEncounterPage(pathname);

  if (!showBanner) return null;

  const openedAtLabel = openedAt
    ? new Date(openedAt).toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  return (
    <div
      role="status"
      className="hub-cash-open-banner hub-print-no-print"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '10px 16px',
        marginBottom: 16,
        background: '#fffbeb',
        border: '1px solid #fcd34d',
        borderRadius: 10,
        fontSize: 13,
        color: '#92400e',
        flexWrap: 'wrap',
      }}
    >
      <Wallet size={16} style={{ flexShrink: 0 }} aria-hidden />
      <span>
        <strong>Caixa aberto{openedAtLabel ? ` desde ${openedAtLabel}` : ''}</strong>
        {pendingBillingCount > 0 && ` — ${pendingBillingCount} item(ns) sem cobrança`}
        {isPreviousDay && ' — sessão de dia anterior'}
      </span>
      <Link
        to="/hub/caixa"
        style={{
          marginLeft: 'auto',
          color: '#b45309',
          fontWeight: 600,
          textDecoration: 'none',
          whiteSpace: 'nowrap',
        }}
      >
        Ir ao Caixa →
      </Link>
    </div>
  );
};

export default HubCashOpenBanner;
