import { describe, expect, it } from 'vitest';
import {
  allocatePaymentsFifo,
  deriveAllocationIdempotencyKey,
  isComandaSettleV1Enabled,
  round2,
} from '../comandaSettlementTypes';

describe('isComandaSettleV1Enabled', () => {
  it('respeita HUB_COMANDA_SETTLE_V1=0', () => {
    const prev = process.env.HUB_COMANDA_SETTLE_V1;
    process.env.HUB_COMANDA_SETTLE_V1 = '0';
    expect(isComandaSettleV1Enabled()).toBe(false);
    process.env.HUB_COMANDA_SETTLE_V1 = prev;
  });
});

describe('allocatePaymentsFifo — identidade liquidação/transação/alocação', () => {
  it('cartão 200 + pix 70 em dois recebíveis (170+100) gera 3 alocações e 2 txs', () => {
    const txCard = '11111111-1111-4111-a111-111111111111';
    const txPix = '22222222-2222-4222-a222-222222222222';
    const plans = allocatePaymentsFifo({
      payments: [
        {
          payment_transaction_id: txCard,
          amount: 200,
          payment_method: 'credit_card',
          card_fee_amount: 10,
          net_amount: 190,
        },
        { payment_transaction_id: txPix, amount: 70, payment_method: 'pix' },
      ],
      existingReceivables: [
        { receivable_id: 'rec-banho', balance_amount: 170, created_at: '2026-12-07T10:00:00Z' },
        { receivable_id: 'rec-desembolo', balance_amount: 100, created_at: '2026-12-08T10:00:00Z' },
      ],
      newGroupBalances: [],
      settleIdempotencyKey: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
    });

    expect(plans).toHaveLength(3);
    expect(plans.filter((p) => p.payment_transaction_id === txCard)).toHaveLength(2);
    expect(plans.filter((p) => p.payment_transaction_id === txPix)).toHaveLength(1);
    expect(round2(plans.reduce((s, p) => s + p.amount, 0))).toBe(270);
    // Banho (mais antigo) recebe primeiro
    expect(plans[0].receivable_id).toBe('rec-banho');
    expect(plans[0].amount).toBe(170);
    expect(plans[1].receivable_id).toBe('rec-desembolo');
    expect(plans[1].amount).toBe(30);
    expect(plans[2].receivable_id).toBe('rec-desembolo');
    expect(plans[2].amount).toBe(70);
    // Taxa do cartão rateada; soma = 10
    const cardFees = plans
      .filter((p) => p.payment_transaction_id === txCard)
      .map((p) => Number(p.card_fee_amount ?? 0));
    expect(round2(cardFees.reduce((s, n) => s + n, 0))).toBe(10);
  });

  it('deriveAllocationIdempotencyKey é determinístico', () => {
    const a = deriveAllocationIdempotencyKey('settle-1', 'tx-1', 'rec-1');
    const b = deriveAllocationIdempotencyKey('settle-1', 'tx-1', 'rec-1');
    expect(a).toBe(b);
    expect(a).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
