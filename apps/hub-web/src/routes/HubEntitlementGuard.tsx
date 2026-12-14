import React, { useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, Lock, Sparkles } from 'lucide-react';
import {
  entitlementBlockedMessage,
  useHubEntitlements,
} from '../hooks/useHubEntitlements';
import { commercialPlanDisplayName } from '../constants/hubLaunchPlans';
import '@petimi/hub-ui/pages/clientes/clientes.css';

type Props = {
  children: React.ReactNode;
};

const RESOURCE_BY_PATH: Array<{ prefix: string; label: string }> = [
  { prefix: '/hub/clinica', label: 'Clínica' },
  { prefix: '/hub/banho-tosa', label: 'Banho e Tosa' },
  { prefix: '/hub/hotel-creche', label: 'Hotel & Creche' },
  { prefix: '/hub/leva-e-traz', label: 'Leva e Traz' },
  { prefix: '/hub/recepcao', label: 'Recepção' },
];

function resourceLabelForPath(pathname: string): string | null {
  const match = RESOURCE_BY_PATH.find(
    (p) => pathname === p.prefix || pathname.startsWith(`${p.prefix}/`),
  );
  return match?.label ?? null;
}

/** Bloqueia deep-links de módulos/áreas fora do plano (além da ocultação no menu). */
const HubEntitlementGuard: React.FC<Props> = ({ children }) => {
  const { pathname } = useLocation();
  const { pathAllowed, subscription } = useHubEntitlements();

  const resourceLabel = useMemo(() => resourceLabelForPath(pathname), [pathname]);
  const planName = commercialPlanDisplayName(
    subscription?.base_plan_slug,
    subscription?.base_plan_slug,
  );

  if (!subscription) {
    return <>{children}</>;
  }

  if (pathAllowed(pathname)) {
    return <>{children}</>;
  }

  return (
    <div className="hub-entitlement-blocked" role="status" aria-live="polite">
      <div className="hub-entitlement-blocked__card">
        <div className="hub-entitlement-blocked__icon" aria-hidden>
          <Lock size={22} strokeWidth={2} />
        </div>
        <h1 className="hub-entitlement-blocked__title">
          {resourceLabel
            ? `${resourceLabel} não está no seu plano`
            : 'Recurso indisponível no seu plano'}
        </h1>
        <p className="hub-entitlement-blocked__text">
          {resourceLabel
            ? `O módulo ${resourceLabel} não faz parte do plano ${planName || 'atual'}. Você pode continuar no que já está liberado ou ver opções de upgrade.`
            : entitlementBlockedMessage('path')}
        </p>
        {planName ? (
          <p className="hub-entitlement-blocked__meta">
            Plano atual: <strong>{planName}</strong>
          </p>
        ) : null}
        <div className="hub-entitlement-blocked__actions">
          <Link to="/hub/assinatura?tab=planos" className="hub-clientes__btn hub-clientes__btn--primary">
            <Sparkles size={16} aria-hidden />
            Ver planos
          </Link>
          <Link to="/hub" className="hub-clientes__btn hub-clientes__btn--ghost">
            <ArrowLeft size={16} aria-hidden />
            Voltar ao início
          </Link>
        </div>
      </div>
    </div>
  );
};

export default HubEntitlementGuard;
