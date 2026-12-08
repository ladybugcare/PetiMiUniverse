import { describe, expect, it } from 'vitest';
import { derivePublicPayUiState } from './publicPayUiState';

describe('derivePublicPayUiState', () => {
  it('aguardando pagamento com saldo e URL', () => {
    const s = derivePublicPayUiState({
      status: 'aberta',
      balanceDue: 170,
      paidTotal: 0,
      paymentCheckoutUrl: 'https://checkout.infinitepay.io/x',
    });
    expect(s.kind).toBe('awaiting_payment');
    expect(s.showPayCta).toBe(true);
  });

  it('pagamento parcial', () => {
    const s = derivePublicPayUiState({
      status: 'aberta',
      balanceDue: 90,
      paidTotal: 80,
      paymentCheckoutUrl: 'https://checkout.infinitepay.io/x',
    });
    expect(s.kind).toBe('partial_payment');
    expect(s.showPayCta).toBe(true);
    expect(s.highlightBalance).toBe(true);
  });

  it('pagamento confirmado', () => {
    const s = derivePublicPayUiState({
      status: 'fechada',
      balanceDue: 0,
      paidTotal: 170,
      paymentCheckoutUrl: null,
    });
    expect(s.kind).toBe('paid');
    expect(s.showPayCta).toBe(false);
  });

  it('comanda cancelada sem CTA', () => {
    const s = derivePublicPayUiState({
      status: 'cancelada',
      balanceDue: 50,
      paidTotal: 0,
      paymentCheckoutUrl: 'https://checkout.infinitepay.io/x',
    });
    expect(s.kind).toBe('cancelled');
    expect(s.showPayCta).toBe(false);
  });

  it('online indisponível com saldo sem URL', () => {
    const s = derivePublicPayUiState({
      status: 'aberta',
      balanceDue: 100,
      paidTotal: 0,
      paymentCheckoutUrl: null,
    });
    expect(s.kind).toBe('online_unavailable');
    expect(s.showPayCta).toBe(false);
  });
});
