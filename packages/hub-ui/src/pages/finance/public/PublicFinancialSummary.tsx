import React from 'react';

function formatBrl(n: number) {
  return Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export type PublicFinancialSummaryProps = {
  subtotal: number;
  discount: number;
  /** Acréscimos — só exibe se > 0. */
  surcharge?: number;
  total: number;
  paidTotal: number;
  balanceDue: number;
  /** Quando parcial, destaca saldo; quando só pendente sem parcial, evita duplicar Total/Pendente. */
  highlightBalance: boolean;
  isPartial: boolean;
};

export const PublicFinancialSummary: React.FC<PublicFinancialSummaryProps> = ({
  subtotal,
  discount,
  surcharge = 0,
  total,
  paidTotal,
  balanceDue,
  highlightBalance,
  isPartial,
}) => {
  const hasDiscount = discount > 0.009;
  const hasSurcharge = surcharge > 0.009;
  const hasPaid = paidTotal > 0.009;
  const hasBalance = balanceDue > 0.009;
  const showSubtotal = Math.abs(subtotal - total) > 0.009 || hasDiscount || hasSurcharge;

  return (
    <section className="hub-public-quote__fin-summary" aria-label="Resumo financeiro">
      <h2 className="hub-public-quote__section-title">Resumo financeiro</h2>
      <div className="hub-public-quote__fin-rows">
        {showSubtotal ? (
          <div className="hub-public-quote__fin-row">
            <span>Subtotal</span>
            <span>{formatBrl(subtotal)}</span>
          </div>
        ) : null}
        {hasDiscount ? (
          <div className="hub-public-quote__fin-row hub-public-quote__fin-row--discount">
            <span>Descontos</span>
            <span>−{formatBrl(discount)}</span>
          </div>
        ) : null}
        {hasSurcharge ? (
          <div className="hub-public-quote__fin-row">
            <span>Acréscimos</span>
            <span>{formatBrl(surcharge)}</span>
          </div>
        ) : null}
        <div
          className={`hub-public-quote__fin-row${
            isPartial || !hasBalance ? ' hub-public-quote__fin-row--total' : ''
          }`}
        >
          <span>Total da comanda</span>
          <span>{formatBrl(total)}</span>
        </div>
        {hasPaid ? (
          <div className="hub-public-quote__fin-row hub-public-quote__fin-row--muted">
            <span>Valor já pago</span>
            <span>{formatBrl(paidTotal)}</span>
          </div>
        ) : null}
        {hasBalance && (isPartial || Math.abs(balanceDue - total) > 0.009) ? (
          <div
            className={`hub-public-quote__fin-row hub-public-quote__fin-row--balance${
              isPartial || highlightBalance ? ' hub-public-quote__fin-row--emphasis' : ''
            }`}
          >
            <span>Saldo a pagar</span>
            <span>{formatBrl(balanceDue)}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
};

export default PublicFinancialSummary;
