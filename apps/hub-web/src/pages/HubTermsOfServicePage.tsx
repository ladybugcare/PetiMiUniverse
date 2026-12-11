import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import {
  HUB_TERMS_EFFECTIVE_AT,
  HUB_TERMS_SECTIONS,
  HUB_TERMS_STATUS_NOTE,
  HUB_TERMS_TITLE,
  HUB_TERMS_VERSION,
  type HubTermsBlock,
} from '../content/hubTermsOfService';
import './hub-onboarding-page.css';

const baseUrl = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
const logoSrc = `${baseUrl}petmi-hub.svg`;

function TermsBlock({ block }: { block: HubTermsBlock }) {
  if (block.type === 'h') {
    return <h3 className="hub-terms__subtitle">{block.text}</h3>;
  }
  if (block.type === 'p') {
    return <p className="hub-terms__p">{block.text}</p>;
  }
  if (block.type === 'ul') {
    return (
      <ul className="hub-terms__list">
        {block.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    );
  }
  return (
    <ol className="hub-terms__list hub-terms__list--ordered">
      {block.items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ol>
  );
}

const HubTermsOfServicePage: React.FC = () => {
  const effectiveLabel = new Date(`${HUB_TERMS_EFFECTIVE_AT}T12:00:00`).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="hub-onboarding-page-root hub-terms-page">
      <div className="hub-onboarding-page-inner hub-terms-page__inner">
        <div className="hub-login-page-logo-row hub-login-page-logo-row--wordmark">
          <img
            src={logoSrc}
            alt="PetMi Hub"
            className="hub-login-page-logo-img hub-login-page-logo-img--wordmark"
            width={206}
            height={48}
          />
          <span className="hub-login-page-tagline">TERMOS DE SERVIÇO</span>
        </div>

        <article className="hub-onboarding-section-card hub-terms-page__card">
          <header className="hub-terms-page__head">
            <h1 className="hub-clientes__title">{HUB_TERMS_TITLE}</h1>
            <p className="hub-terms-page__meta">
              Versão {HUB_TERMS_VERSION} · vigente a partir de {effectiveLabel}
            </p>
            <p className="hub-terms-page__note" role="note">
              {HUB_TERMS_STATUS_NOTE}
            </p>
          </header>

          {HUB_TERMS_SECTIONS.map((section) => (
            <section key={section.id} id={`termos-${section.id}`} className="hub-terms__section">
              <h2 className="hub-terms__title">{section.title}</h2>
              {section.blocks.map((block, idx) => (
                <TermsBlock key={`${section.id}-${idx}`} block={block} />
              ))}
            </section>
          ))}
        </article>

        <p className="hub-terms-page__footer-nav">
          <Link to="/signup" className="hub-trial-welcome__back">
            <ArrowLeft size={16} strokeWidth={2} aria-hidden />
            Voltar ao cadastro
          </Link>
        </p>
      </div>
    </div>
  );
};

export default HubTermsOfServicePage;
