/** @vitest-environment jsdom */
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckoutProviderSelector } from './CheckoutProviderSelector';

describe('CheckoutProviderSelector', () => {
  afterEach(() => cleanup());

  it('seleciona automaticamente quando há um único provedor', () => {
    render(
      <CheckoutProviderSelector
        eligible={[{ id: 'mercadopago', name: 'Mercado Pago' }]}
        value="mercadopago"
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('checkout-provider-single').textContent).toMatch(/Mercado Pago/);
  });

  it('permite escolha quando os dois provedores estão elegíveis', () => {
    render(
      <CheckoutProviderSelector
        eligible={[
          { id: 'infinitepay', name: 'InfinitePay' },
          { id: 'mercadopago', name: 'Mercado Pago' },
        ]}
        value="infinitepay"
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('checkout-provider-selector')).toBeTruthy();
    expect(screen.getByLabelText('Mercado Pago')).toBeTruthy();
  });

  it('mostra estado indisponível sem bloquear a cobrança manual', () => {
    render(<CheckoutProviderSelector eligible={[]} value={null} onChange={vi.fn()} />);
    expect(screen.getByTestId('checkout-provider-unavailable').textContent).toMatch(/cobrança manual/);
  });
});
