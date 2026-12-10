import React from 'react';
import { HubCheckbox } from '@petimi/hub-ui';

type Props = {
  termsAccepted: boolean;
  onTermsChange: (accepted: boolean) => void;
};

/** Onboarding de novos estabelecimentos: trial 30 dias (Programa Fundadores encerrado). */
const HubTrialPlanCard: React.FC<Props> = ({ termsAccepted, onTermsChange }) => {
  return (
    <div className="hub-onboarding-founder">
      <section className="hub-assinatura__founder" aria-current="true">
        <p className="hub-assinatura__founder-seal">Avaliação gratuita · 30 dias</p>
        <article className="hub-assinatura__beta">
          <div className="hub-assinatura__beta-status">
            <span className="hub-assinatura__beta-kicker">Trial Essencial</span>
            <h2 className="hub-assinatura__beta-title">Comece com 30 dias gratuitos</h2>
            <p className="hub-assinatura__beta-lead">
              Experiência equivalente ao plano Essencial: quatro módulos operacionais, Core, até 5
              usuários e 1 unidade — sem cartão nesta etapa.
            </p>
          </div>
          <div className="hub-assinatura__beta-benefit">
            <p className="hub-assinatura__beta-copy">
              Ao final do trial você pode contratar um plano. Não há cobrança automática: a mensalidade
              só começa com autorização financeira.
            </p>
            <p className="hub-assinatura__beta-copy">
              O Programa Parceiros Fundadores está encerrado para novos participantes. Condições
              especiais continuam disponíveis apenas para estabelecimentos já reconhecidos ou por
              negociação comercial.
            </p>
          </div>
        </article>
      </section>
      <HubCheckbox
        className="hub-onboarding-toggle-row hub-onboarding-field--full"
        checked={termsAccepted}
        onChange={onTermsChange}
      >
        Li e aceito iniciar o período de avaliação de 30 dias do PetMi Hub
      </HubCheckbox>
    </div>
  );
};

export default HubTrialPlanCard;
