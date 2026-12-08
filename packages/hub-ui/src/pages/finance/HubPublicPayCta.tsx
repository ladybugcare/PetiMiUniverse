import React from 'react';

export type HubPublicPayCtaProps = {
  checkoutUrl: string;
  amountLabel: string;
  /** Nome do provedor — discreto, não é identidade do botão. */
  providerLabel?: string;
  /** Variante inline (card) ou barra sticky (mobile). */
  variant?: 'inline' | 'bar';
};

/** CTA de pagamento online (Petmi Recebe) nas páginas públicas. */
export const HubPublicPayCta: React.FC<HubPublicPayCtaProps> = ({
  checkoutUrl,
  amountLabel,
  providerLabel = 'InfinitePay',
  variant = 'inline',
}) => {
  if (variant === 'bar') {
    return (
      <div className="hub-public-quote__pay-bar" role="region" aria-label="Pagamento">
        <div className="hub-public-quote__pay-bar-inner">
          <div className="hub-public-quote__pay-bar-amount">
            <span className="hub-public-quote__pay-bar-label">A pagar</span>
            <strong className="hub-public-quote__pay-bar-value">{amountLabel}</strong>
          </div>
          <a
            className="hub-public-quote__pay-btn"
            href={checkoutUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Pagar agora
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="hub-public-quote__pay-cta">
      <a
        className="hub-public-quote__pay-btn"
        href={checkoutUrl}
        target="_blank"
        rel="noopener noreferrer"
      >
        Pagar agora
      </a>
      <p className="hub-public-quote__pay-provider">Pagamento processado pela {providerLabel}</p>
      <p className="hub-public-quote__pay-hint">Você será direcionado ao ambiente de pagamento.</p>
    </div>
  );
};

export default HubPublicPayCta;
