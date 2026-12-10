import crypto from 'crypto';
import { isValidMercadoPagoSignature, isAuthorizedPaymentApproved } from '../hubMercadoPago.js';
import { buildPlatformBillingDedupeKey } from '../hubPlatformBillingInbox.js';
import {
  billingPeriodKeyFromDate,
  derivePaymentOutcome,
  resolveBillingCompetence,
} from '../hubPlatformBillingProcessor.js';

describe('hubPlatformBilling Fase 1B helpers', () => {
  it('HMAC oficial continua válido', () => {
    const secret = 'segredo-teste';
    const dataId = 'ABC123';
    const requestId = 'req-1';
    const ts = '1700000000';
    const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
    const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
    expect(
      isValidMercadoPagoSignature({
        signatureHeader: `ts=${ts},v1=${v1}`,
        requestId,
        dataId,
        secret,
      }),
    ).toBe(true);
  });

  it('dedupe_key difere por data_id e request_id', () => {
    const a = buildPlatformBillingDedupeKey({
      source: 'webhook',
      topic: 'subscription_preapproval',
      dataId: '1',
      requestId: 'r1',
    });
    const b = buildPlatformBillingDedupeKey({
      source: 'webhook',
      topic: 'subscription_preapproval',
      dataId: '1',
      requestId: 'r1',
    });
    const c = buildPlatformBillingDedupeKey({
      source: 'webhook',
      topic: 'subscription_preapproval',
      dataId: '2',
      requestId: 'r1',
    });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('billing_period_key por competência UTC', () => {
    expect(billingPeriodKeyFromDate('2026-04-15T12:00:00.000Z')).toBe('2026-04');
    expect(billingPeriodKeyFromDate(null)).toBeNull();
  });

  it('authorized_payment aprovado exige payment.approved (não só processed)', () => {
    expect(
      isAuthorizedPaymentApproved({
        id: 1,
        status: 'processed',
        payment: { id: 9, status: 'rejected' },
      }),
    ).toBe(false);
    expect(
      isAuthorizedPaymentApproved({
        id: 1,
        status: 'processed',
        payment: { id: 9, status: 'approved' },
      }),
    ).toBe(true);
  });

  it('competência prefere debit_date e nunca depende só de aprovação tardia', () => {
    expect(
      resolveBillingCompetence({
        debit_date: '2026-03-01T00:00:00.000Z',
        date_created: '2026-04-15T00:00:00.000Z',
      }),
    ).toEqual({ periodKey: '2026-03', competenceSource: 'debit_date', unambiguous: true });
  });

  it('sem debit_date a competência é ambígua (não concede vigência)', () => {
    expect(
      resolveBillingCompetence({
        debit_date: null,
        date_created: '2026-04-15T00:00:00.000Z',
      }),
    ).toEqual({
      periodKey: '2026-04',
      competenceSource: 'date_created',
      unambiguous: false,
    });
  });

  it('estorno e chargeback são outcomes distintos (sem política de corte automática)', () => {
    expect(
      derivePaymentOutcome({
        id: 1,
        status: 'processed',
        payment: { id: 2, status: 'refunded' },
      }),
    ).toBe('refunded');
    expect(
      derivePaymentOutcome({
        id: 1,
        status: 'processed',
        payment: { id: 2, status: 'charged_back' },
      }),
    ).toBe('charged_back');
    expect(
      derivePaymentOutcome({
        id: 1,
        status: 'processed',
        payment: { id: 2, status: 'approved' },
      }),
    ).toBe('approved');
  });

  it('billingPeriodKeyFromDate formata YYYY-MM', () => {
    expect(billingPeriodKeyFromDate('2026-04-15T12:00:00.000Z')).toBe('2026-04');
  });
});
