/** Estados financeiros observáveis na comanda pública (só dados já existentes). */
export type PublicPayUiKind =
  | 'awaiting_payment'
  | 'partial_payment'
  | 'paid'
  | 'cancelled'
  | 'online_unavailable'
  | 'neutral';

export type PublicPayUiState = {
  kind: PublicPayUiKind;
  /** Título do card de pagamento. */
  title: string;
  /** Mostrar CTA «Pagar agora». */
  showPayCta: boolean;
  /** Destacar saldo a pagar no resumo. */
  highlightBalance: boolean;
};

const EPS = 0.009;

/**
 * Deriva a UI financeira a partir de status operacional + saldos + URL de checkout.
 * Não inventa estados sem suporte no backend (processando / falhou / comprovante).
 */
export function derivePublicPayUiState(opts: {
  status: string;
  balanceDue: number;
  paidTotal: number;
  paymentCheckoutUrl: string | null | undefined;
}): PublicPayUiState {
  const status = String(opts.status ?? '');
  const balanceDue = Number(opts.balanceDue ?? 0);
  const paidTotal = Number(opts.paidTotal ?? 0);
  const hasUrl = Boolean(opts.paymentCheckoutUrl?.trim());
  const hasBalance = balanceDue > EPS;
  const hasPaid = paidTotal > EPS;

  if (status === 'cancelada') {
    return {
      kind: 'cancelled',
      title: 'Comanda cancelada',
      showPayCta: false,
      highlightBalance: false,
    };
  }

  if (!hasBalance && hasPaid) {
    return {
      kind: 'paid',
      title: 'Pagamento confirmado',
      showPayCta: false,
      highlightBalance: false,
    };
  }

  if (hasBalance && hasUrl) {
    if (hasPaid) {
      return {
        kind: 'partial_payment',
        title: 'Pagamento parcial',
        showPayCta: true,
        highlightBalance: true,
      };
    }
    return {
      kind: 'awaiting_payment',
      title: 'Aguardando pagamento',
      showPayCta: true,
      highlightBalance: true,
    };
  }

  if (hasBalance && !hasUrl) {
    return {
      kind: 'online_unavailable',
      title: 'Pagamento online indisponível',
      showPayCta: false,
      highlightBalance: true,
    };
  }

  return {
    kind: 'neutral',
    title: 'Resumo da comanda',
    showPayCta: false,
    highlightBalance: false,
  };
}
