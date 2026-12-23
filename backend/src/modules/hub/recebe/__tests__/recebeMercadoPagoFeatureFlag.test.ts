import {
  assertRecebeMercadoPagoChargeEnabled,
  assertRecebeMercadoPagoPaymentConfirmationUnavailable,
  assertRecebeMercadoPagoUnavailable,
  evaluateRecebeMercadoPagoFeatureFlag,
} from '../recebeMercadoPagoFeatureFlag.js';
import { getTutorPaymentProvider } from '../providers/getTutorPaymentProvider.js';
import { ledgerNoteForProvider } from '../providers/types.js';

describe('evaluateRecebeMercadoPagoFeatureFlag', () => {
  const original = process.env.HUB_RECEBE_MERCADOPAGO_ENABLED;
  const originalPipeline = process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE;

  afterEach(() => {
    if (original === undefined) delete process.env.HUB_RECEBE_MERCADOPAGO_ENABLED;
    else process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = original;
    if (originalPipeline === undefined) delete process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE;
    else process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE = originalPipeline;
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
    expect(() => assertRecebeMercadoPagoChargeEnabled()).toThrow(/não está habilitado/);
  });

  it('a flag de cobrança sozinha não libera o adapter Orders', () => {
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    delete process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE;
    expect(() => getTutorPaymentProvider('mercadopago')).toThrow(/confirmação e a conciliação/);
    expect(() => assertRecebeMercadoPagoChargeEnabled()).toThrow(
      /RECEBE_MERCADOPAGO_FINANCIAL_PIPELINE_UNAVAILABLE|confirmação e a conciliação/,
    );
  });

  it('em teste isolado, flag e pipeline liberam o adapter mockado', () => {
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    process.env.HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE = 'true';
    expect(getTutorPaymentProvider('mercadopago').id).toBe('mercadopago');
  });

  it('pipeline de teste não libera cobrança fora do Jest', async () => {
    const { isRecebeMercadoPagoFinancialPipelineReady, isRecebeMercadoPagoCheckoutEnabled } = await import(
      '../recebeMercadoPagoFeatureFlag.js'
    );
    expect(
      isRecebeMercadoPagoFinancialPipelineReady({
        NODE_ENV: 'production',
        HUB_RECEBE_MERCADOPAGO_ENABLED: 'true',
        HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE: 'true',
      }),
    ).toBe(false);
    expect(
      isRecebeMercadoPagoCheckoutEnabled({
        NODE_ENV: 'staging',
        HUB_RECEBE_MERCADOPAGO_ENABLED: 'true',
        HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE: 'true',
      }),
    ).toBe(false);
    expect(
      isRecebeMercadoPagoFinancialPipelineReady({
        NODE_ENV: 'test',
        HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE: 'true',
      }),
    ).toBe(false);
  });

  it('confirmação de pagamento permanece bloqueada mesmo com a flag de cobrança ligada', () => {
    process.env.HUB_RECEBE_MERCADOPAGO_ENABLED = 'true';
    expect(() => assertRecebeMercadoPagoPaymentConfirmationUnavailable()).toThrow(
      /confirmação de pagamento Mercado Pago ainda não está disponível/,
    );
  });

  it('InfinitePay continua disponível na factory', () => {
    expect(getTutorPaymentProvider('infinitepay').id).toBe('infinitepay');
  });

  it('nota do ledger segue o provedor', () => {
    expect(ledgerNoteForProvider('infinitepay')).toBe('Petmi Recebe / InfinitePay');
    expect(ledgerNoteForProvider('mercadopago')).toBe('Petmi Recebe / Mercado Pago');
  });
});
