import React from 'react';
import type { PublicPayUiKind } from '../publicPayUiState';
import { HubPublicPayCta } from '../HubPublicPayCta';

export type PublicPayStatusCardProps = {
  kind: PublicPayUiKind;
  title: string;
  /** Valor em destaque (saldo a pagar ou total pago). */
  amountLabel: string;
  amountCaption?: string;
  showPayCta: boolean;
  checkoutUrl?: string;
  providerLabel?: string;
  /** Mensagem auxiliar (ex.: online indisponível). */
  message?: string | null;
};

export const PublicPayStatusCard: React.FC<PublicPayStatusCardProps> = ({
  kind,
  title,
  amountLabel,
  amountCaption = 'Valor a pagar',
  showPayCta,
  checkoutUrl = '',
  providerLabel = 'InfinitePay',
  message,
}) => {
  return (
    <section
      className={`hub-public-quote__pay-status hub-public-quote__pay-status--${kind}`}
      aria-label={title}
    >
      <p className="hub-public-quote__pay-status-title">{title}</p>
      {kind !== 'cancelled' && kind !== 'online_unavailable' && kind !== 'neutral' ? (
        <>
          <p className="hub-public-quote__pay-status-caption">{amountCaption}</p>
          <p className="hub-public-quote__pay-status-amount">{amountLabel}</p>
        </>
      ) : null}
      {kind === 'online_unavailable' || kind === 'cancelled' ? (
        <p className="hub-public-quote__pay-status-amount hub-public-quote__pay-status-amount--muted">
          {amountLabel}
        </p>
      ) : null}
      {message ? <p className="hub-public-quote__pay-status-msg">{message}</p> : null}
      {showPayCta && checkoutUrl ? (
        <div className="hub-public-quote__pay-status-cta">
          <HubPublicPayCta
            checkoutUrl={checkoutUrl}
            amountLabel={amountLabel}
            providerLabel={providerLabel}
            variant="inline"
          />
        </div>
      ) : null}
    </section>
  );
};

export default PublicPayStatusCard;
