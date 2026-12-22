import {
  assertRecebeMercadoPagoUnavailable,
  evaluateRecebeMercadoPagoFeatureFlag,
} from '../recebeMercadoPagoFeatureFlag.js';
import { getTutorPaymentProvider } from '../providers/getTutorPaymentProvider.js';
import { ledgerNoteForProvider } from '../providers/types.js';

describe('evaluateRecebeMercadoPagoFeatureFlag', () => {
  const original = process.env.HUB_RECEBE_MERCADOPAGO_ENABLED;

  afterEach(() => {
    if (original === undefined) delete process.env.HUB_RECEBE_MERCADOPAGO_ENABLED;
    else process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = original;
  });

  it('fail-closed sem env', () => {
    expect(evaluateRecebeMercadoPagoFeatureFlag({}).enabled).toBe(false);
  });

  it('só aceita exact true', () => {
    expect(evaluateRecebeMercadoPagoFeatureFlag({ HUB_RECEBE_MERCADOPAGO_ENABLED: 'true' }).enabled).toBe(true);
    expect(evaluateRecebeMercadoPagoFeatureFlag({ HUB_RECEBE_MERCADOPAGO_ENABLED: 'TRUE' }).enabled).toBe(false);
    expect(evaluateRecebeMercadoPagoFeatureFlag({ HUB_RECEBE_MERCADOPAGO_ENABLED: '1' }).enabled).toBe(false);
  });

  it('backend recusa Mercado Pago com a flag desligada', () => {
    delete process.env.HUB_RECEBE_MERCADOPAGO_ENABLED;
    expect(() => getTutorPaymentProvider('mercadopago')).toThrow(/não está habilitado/);
    expect(() => assertRecebeMercadoPagoUnavailable()).toThrow(/não está habilitado/);
  });

  it('mesmo com a flag ligada, A1 ainda não disponibiliza cobrança', () => {
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    expect(() => getTutorPaymentProvider('mercadopago')).toThrow(/ainda não está disponível/);
  });

  it('InfinitePay continua disponível na factory', () => {
    expect(getTutorPaymentProvider('infinitepay').id).toBe('infinitepay');
  });

  it('nota do ledger segue o provedor', () => {
    expect(ledgerNoteForProvider('infinitepay')).toBe('Petmi Recebe / InfinitePay');
    expect(ledgerNoteForProvider('mercadopago')).toBe('Petmi Recebe / Mercado Pago');
  });
});
