import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CreditCard } from 'lucide-react';
import { useHubEntitlements } from '../hooks/useHubEntitlements';
import { isClinicalEncounterPage } from '../utils/clinicalEncounterRoute';

/** Avisos de assinatura — sem dados financeiros sensíveis; enforce continua no backend. */
const HubSubscriptionBanner: React.FC = () => {
  const { pathname } = useLocation();
  const { subscription, accessMode, limitsExceeded } = useHubEntitlements();

  if (!subscription || pathname.startsWith('/hub/assinatura') || isClinicalEncounterPage(pathname)) return null;

  const status = subscription.status;
  const noticeCode = (subscription as { notice_code?: string | null }).notice_code;
  let message: string | null = null;

  if (noticeCode === 'mp_communication_temporary') {
    message =
      'Não foi possível confirmar o status no Mercado Pago agora. Tente novamente em Assinatura.';
  } else if (noticeCode === 'trial_expired') {
    message =
      'O período de avaliação terminou. Contrate um plano para voltar a operar com acesso completo.';
  } else if (noticeCode === 'trial_active' || (status === 'trialing' && accessMode === 'full')) {
    message =
      'Período de avaliação ativo. Contrate quando quiser — a cobrança só começa após o fim do trial.';
  } else if (status === 'pending_payment') {
    message = 'Pagamento da mensalidade ainda pendente de autorização.';
  } else if (status === 'past_due') {
    message =
      accessMode === 'read_history'
        ? 'Falha na renovação: acesso limitado à continuidade operacional. Regularize o pagamento.'
        : 'Renovação em atraso — tolerância com acesso completo. Regularize para evitar restrições.';
  } else if (status === 'suspended') {
    message =
      'Assinatura suspensa comercialmente. Conclua operações em andamento e regularize em Assinatura.';
  } else if (status === 'canceled') {
    message =
      accessMode === 'full'
        ? 'Assinatura cancelada. Você mantém acesso até o fim do período já pago.'
        : 'Assinatura cancelada. Reative o plano para voltar a operar normalmente.';
  } else if (limitsExceeded) {
    message =
      'Sua clínica está acima dos limites do plano. Não é possível criar novas unidades ou convidar usuários até o upgrade.';
  }

  if (!message) return null;

  return (
    <div className="hub-subscription-banner" role="status">
      <span className="hub-subscription-banner__text">
        <CreditCard size={16} aria-hidden />
        {message}
      </span>
      <Link to="/hub/assinatura" className="hub-subscription-banner__link">
        Ver plano
      </Link>
    </div>
  );
};

export default HubSubscriptionBanner;
