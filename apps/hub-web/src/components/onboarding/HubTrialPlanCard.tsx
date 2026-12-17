import React from 'react';
import {
  BarChart3,
  Building2,
  CalendarDays,
  Car,
  Check,
  ChevronLeft,
  ChevronRight,
  Hotel,
  Scissors,
  Stethoscope,
  Users,
  Wallet,
} from 'lucide-react';
import { HubCheckbox } from '@petimi/hub-ui';
import { HUB_TERMS_VERSION } from '../../content/hubTermsOfService';

type Props = {
  trialTermsAccepted: boolean;
  onTrialTermsChange: (accepted: boolean) => void;
  tosAccepted: boolean;
  onTosChange: (accepted: boolean) => void;
  onCancel?: () => void;
  onBack: () => void;
  onStart: () => void;
  loading?: boolean;
};

const MODULES = [
  { key: 'clinic', label: 'Clínica Veterinária', Icon: Stethoscope },
  { key: 'grooming', label: 'Banho e Tosa', Icon: Scissors },
  { key: 'boarding', label: 'Hotel & Creche', Icon: Hotel },
  { key: 'transport', label: 'Leva e Traz', Icon: Car },
] as const;

const MANAGEMENT = [
  { key: 'agenda', label: 'Agenda e clientes', Icon: CalendarDays },
  { key: 'finance', label: 'Gestão financeira', Icon: Wallet },
  { key: 'inventory', label: 'Estoque e relatórios', Icon: BarChart3 },
  { key: 'team', label: 'Gestão da equipe', Icon: Users },
] as const;

const TRUST = [
  'Nenhum cartão de crédito necessário',
  'Sem cobrança automática',
  'Escolha seu plano quando estiver pronto',
] as const;

/** Última etapa do onboarding: boas-vindas ao trial de 30 dias (sem jargão interno). */
const HubTrialPlanCard: React.FC<Props> = ({
  trialTermsAccepted,
  onTrialTermsChange,
  tosAccepted,
  onTosChange,
  onCancel,
  onBack,
  onStart,
  loading = false,
}) => {
  const canStart = trialTermsAccepted && tosAccepted;

  return (
    <div className="hub-trial-welcome">
      <header className="hub-trial-welcome__hero">
        <h2 className="hub-trial-welcome__title">30 dias por nossa conta.</h2>
        <p className="hub-trial-welcome__lead">
          Explore todos os módulos operacionais do PetMi Hub e descubra como podemos facilitar a
          rotina do seu estabelecimento.
        </p>
        <p className="hub-trial-welcome__price">R$ 0,00 nos primeiros 30 dias</p>
      </header>

      <hr className="hub-trial-welcome__rule" />

      <section className="hub-trial-welcome__section" aria-labelledby="hub-trial-features-title">
        <h3 id="hub-trial-features-title" className="hub-trial-welcome__section-title">
          Tudo isso está disponível para você
        </h3>
        <ul className="hub-trial-welcome__grid">
          {[...MODULES, ...MANAGEMENT].map(({ key, label, Icon }) => (
            <li key={key}>
              <span className="hub-trial-welcome__feature-icon" aria-hidden>
                <Icon size={16} strokeWidth={1.75} />
              </span>
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </section>

      <div className="hub-trial-welcome__limits" role="group" aria-label="Limites do período gratuito">
        <div className="hub-trial-welcome__limit">
          <Users size={18} strokeWidth={1.75} aria-hidden />
          <div>
            <strong>5 usuários</strong>
            <span>Para sua equipe</span>
          </div>
        </div>
        <div className="hub-trial-welcome__limit">
          <Building2 size={18} strokeWidth={1.75} aria-hidden />
          <div>
            <strong>1 unidade</strong>
            <span>Para sua operação</span>
          </div>
        </div>
      </div>

      <ul className="hub-trial-welcome__trust">
        {TRUST.map((item) => (
          <li key={item}>
            <Check size={16} strokeWidth={2.25} aria-hidden />
            <span>{item}</span>
          </li>
        ))}
      </ul>

      <HubCheckbox
        className="hub-onboarding-toggle-row hub-onboarding-field--full hub-trial-welcome__terms"
        checked={trialTermsAccepted}
        onChange={onTrialTermsChange}
      >
        Li e concordo em iniciar meu período gratuito de 30 dias.
      </HubCheckbox>

      <HubCheckbox
        className="hub-onboarding-toggle-row hub-onboarding-field--full hub-trial-welcome__terms"
        checked={tosAccepted}
        onChange={onTosChange}
      >
        Li e concordo com os{' '}
        <a
          className="hub-trial-welcome__tos-link"
          href="/termos"
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
        >
          Termos de Serviço
        </a>{' '}
        do PetMi Hub (versão {HUB_TERMS_VERSION}).
      </HubCheckbox>

      <div className="hub-trial-welcome__actions">
        <button
          type="button"
          className="pet-wizard__btn pet-wizard__btn--primary hub-trial-welcome__cta"
          disabled={!canStart || loading}
          onClick={onStart}
        >
          {loading ? 'Ativando…' : 'Começar meus 30 dias gratuitos'}
          {!loading ? <ChevronRight size={18} strokeWidth={2} aria-hidden /> : null}
        </button>
        <p className="hub-trial-welcome__footnote">
          Você poderá escolher seu plano ao final do período gratuito. Nenhuma cobrança será
          realizada sem sua autorização.
        </p>
        <div className="hub-trial-welcome__nav">
          <button type="button" className="hub-trial-welcome__back" onClick={onBack} disabled={loading}>
            <ChevronLeft size={16} strokeWidth={2} aria-hidden />
            Voltar à etapa anterior
          </button>
          {onCancel ? (
            <button
              type="button"
              className="hub-trial-welcome__exit"
              onClick={onCancel}
              disabled={loading}
            >
              Sair
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default HubTrialPlanCard;
