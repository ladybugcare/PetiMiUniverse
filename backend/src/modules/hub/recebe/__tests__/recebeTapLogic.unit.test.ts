import {
  buildInfiniteTapDeeplink,
  buildTapHandoffUrl,
  hashTapToken,
  mapAllocatePaymentMethod,
  sanitizeTapReturnPayload,
  tapConfirmDiverges,
  tapPaymentMethodToCapture,
} from '../recebeTapLogic.js';

describe('recebeTapLogic', () => {
  it('QR aponta para HTTPS do Hub com token opaco', () => {
    const url = buildTapHandoffUrl('abcTOKEN', { HUB_WEB_URL: 'https://hub-staging.petmi.app' });
    expect(url).toBe('https://hub-staging.petmi.app/hub/recebe/tap/abcTOKEN');
    expect(url).not.toContain('infinitepaydash://');
    expect(url).not.toMatch(/jwt|api[_-]?key/i);
  });

  it('deeplink Tap não entra no QR e carrega snapshot', () => {
    const link = buildInfiniteTapDeeplink({
      amountCents: 1500,
      paymentMethod: 'debit',
      installments: 3,
      orderId: 'order-1',
      resultUrl: 'https://hub.petmi.app/hub/recebe/tap/retorno?handoff=h1',
      handle: '$clinica',
      docNumber: '12.345.678/0001-90',
    });
    expect(link.startsWith('infinitepaydash://infinitetap-app?')).toBe(true);
    expect(link).toContain('amount=1500');
    expect(link).toContain('payment_method=debit');
    expect(link).toContain('installments=1');
    expect(link).toContain('order_id=order-1');
    expect(link).toContain('handle=clinica');
    expect(link).toContain('doc_number=12345678000190');
  });

  it('hash do token é estável e não devolve o claro', () => {
    const token = 'token-claro';
    expect(hashTapToken(token)).toBe(hashTapToken(token));
    expect(hashTapToken(token)).not.toContain(token);
  });

  it('débito mapeia para debit_card e Tap desconhecido não vira pix', () => {
    expect(tapPaymentMethodToCapture('debit')).toBe('debit_card');
    expect(mapAllocatePaymentMethod('debit_card')).toBe('debit_card');
    expect(mapAllocatePaymentMethod(null, { requireKnown: true })).toBeNull();
    expect(mapAllocatePaymentMethod(null)).toBeNull();
    expect(mapAllocatePaymentMethod('boleto')).toBeNull();
  });

  it('sanitiza retorno e detecta divergência de handle', () => {
    const sanitized = sanitizeTapReturnPayload({
      nsu: ' 123 ',
      aut: 'A1',
      extra: 'drop',
      handle: 'loja',
    });
    expect(sanitized).toEqual({ nsu: '123', aut: 'A1', handle: 'loja' });
    expect(
      tapConfirmDiverges({
        intentAmountCents: 100,
        expectedCapture: 'credit_card',
        expectedInstallments: 1,
        expectedHandle: 'loja',
        returnHandle: 'outra',
      }),
    ).toBe('handle_mismatch');
  });
});
