import { describe, expect, it } from 'vitest';
import { buildWhatsAppMessageRecebeCheckout } from './hubComandaShareUtils';

describe('buildWhatsAppMessageRecebeCheckout', () => {
  it('monta mensagem com checkout InfinitePay e valor', () => {
    const msg = buildWhatsAppMessageRecebeCheckout(
      'Camila',
      'https://checkout.infinitepay.io/abc',
      'R$ 1,00',
    );
    expect(msg).toContain('Olá, Camila!');
    expect(msg).toContain('R$ 1,00');
    expect(msg).toContain('https://checkout.infinitepay.io/abc');
    expect(msg).not.toContain('localhost:3002/comanda');
  });

  it('inclui vencimento quando informado', () => {
    const msg = buildWhatsAppMessageRecebeCheckout(
      'Ana',
      'https://pay.example/x',
      'R$ 10,00',
      '10 de dezembro de 2026',
    );
    expect(msg).toContain('Vencimento: 10 de dezembro de 2026.');
  });

  it('omite vencimento placeholder', () => {
    const msg = buildWhatsAppMessageRecebeCheckout('Ana', 'https://pay.example/x', 'R$ 10,00', '—');
    expect(msg).not.toContain('Vencimento');
  });
});
