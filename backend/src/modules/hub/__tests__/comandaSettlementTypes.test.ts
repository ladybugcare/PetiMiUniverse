import { describe, it, expect } from 'vitest';
import {
  allocatePaymentsFifo,
  deriveAllocationIdempotencyKey,
  type SettlementPaymentLineInput,
} from '../comandaSettlementTypes';

const settleKey = '00000000-0000-0000-0000-000000000001';

function pay(partial: Partial<SettlementPaymentLineInput> & { amount: number }): SettlementPaymentLineInput {
  return {
    payment_transaction_id: partial.payment_transaction_id ?? '10000000-0000-0000-0000-000000000000',
    amount: partial.amount,
    payment_method: partial.payment_method ?? 'cash',
    cash_session_id: partial.cash_session_id ?? null,
    installments: partial.installments ?? 1,
    tendered_amount: partial.tendered_amount ?? null,
    notes: partial.notes ?? null,
    card_fee_rate_percent: partial.card_fee_rate_percent ?? null,
    card_fee_amount: partial.card_fee_amount ?? null,
    net_amount: partial.net_amount ?? null,
  };
}

describe('allocatePaymentsFifo', () => {
  it('aloca integralmente contra um único recebível existente', () => {
    const plans = allocatePaymentsFifo({
      payments: [pay({ amount: 100 })],
      existingReceivables: [
        { receivable_id: 'r1', balance_amount: 100, created_at: '2025-01-01T00:00:00Z' },
      ],
      newGroupBalances: [],
      settleIdempotencyKey: settleKey,
    });
    expect(plans).toHaveLength(1);
    expect(plans[0].receivable_id).toBe('r1');
    expect(plans[0].amount).toBe(100);
    expect(plans[0].new_group_index).toBeNull();
  });

  it('aloca parcialmente deixando restante no mesmo recebível', () => {
    const plans = allocatePaymentsFifo({
      payments: [pay({ amount: 40 })],
      existingReceivables: [
        { receivable_id: 'r1', balance_amount: 100, created_at: '2025-01-01T00:00:00Z' },
      ],
      newGroupBalances: [],
      settleIdempotencyKey: settleKey,
    });
    expect(plans).toHaveLength(1);
    expect(plans[0].amount).toBe(40);
  });

  it('divide um pagamento entre dois recebíveis (FIFO por created_at)', () => {
    const plans = allocatePaymentsFifo({
      payments: [pay({ amount: 150 })],
      existingReceivables: [
        { receivable_id: 'r2', balance_amount: 100, created_at: '2025-02-01T00:00:00Z' },
        { receivable_id: 'r1', balance_amount: 100, created_at: '2025-01-01T00:00:00Z' },
      ],
      newGroupBalances: [],
      settleIdempotencyKey: settleKey,
    });
    expect(plans).toHaveLength(2);
    // FIFO: r1 primeiro (created_at mais antigo)
    expect(plans[0].receivable_id).toBe('r1');
    expect(plans[0].amount).toBe(100);
    expect(plans[1].receivable_id).toBe('r2');
    expect(plans[1].amount).toBe(50);
  });

  it('fluxo misto: cobre recebível existente antes de novos grupos', () => {
    const plans = allocatePaymentsFifo({
      payments: [pay({ amount: 180 })],
      existingReceivables: [
        { receivable_id: 'r1', balance_amount: 80, created_at: '2025-01-01T00:00:00Z' },
      ],
      newGroupBalances: [{ group_index: 0, balance_amount: 100 }],
      settleIdempotencyKey: settleKey,
    });
    expect(plans).toHaveLength(2);
    expect(plans[0].receivable_id).toBe('r1');
    expect(plans[0].amount).toBe(80);
    expect(plans[1].new_group_index).toBe(0);
    expect(plans[1].amount).toBe(100);
  });

  it('erro quando pagamento excede saldo total', () => {
    expect(() =>
      allocatePaymentsFifo({
        payments: [pay({ amount: 200 })],
        existingReceivables: [
          { receivable_id: 'r1', balance_amount: 100, created_at: '2025-01-01T00:00:00Z' },
        ],
        newGroupBalances: [],
        settleIdempotencyKey: settleKey,
      }),
    ).toThrow(/PAYMENT_EXCEEDS_BALANCE/);
  });

  it('rateia taxa de cartão entre alocações da mesma transação (última absorve arredondamento)', () => {
    const txId = '20000000-0000-0000-0000-000000000000';
    const plans = allocatePaymentsFifo({
      payments: [
        pay({
          payment_transaction_id: txId,
          amount: 100,
          payment_method: 'credit_card',
          card_fee_amount: 3.33,
          net_amount: 96.67,
          card_fee_rate_percent: 3.33,
        }),
      ],
      existingReceivables: [
        { receivable_id: 'r1', balance_amount: 60, created_at: '2025-01-01T00:00:00Z' },
        { receivable_id: 'r2', balance_amount: 40, created_at: '2025-01-02T00:00:00Z' },
      ],
      newGroupBalances: [],
      settleIdempotencyKey: settleKey,
    });
    expect(plans).toHaveLength(2);
    const sumFee = (plans[0].card_fee_amount ?? 0) + (plans[1].card_fee_amount ?? 0);
    const sumNet = (plans[0].net_amount ?? 0) + (plans[1].net_amount ?? 0);
    expect(Math.round(sumFee * 100) / 100).toBe(3.33);
    expect(Math.round(sumNet * 100) / 100).toBe(96.67);
    expect(plans[0].card_fee_rate_percent).toBe(3.33);
  });

  it('idempotency_key é determinístico por (settle_key, tx, receivable)', () => {
    const k1 = deriveAllocationIdempotencyKey(settleKey, 'tx', 'r1');
    const k2 = deriveAllocationIdempotencyKey(settleKey, 'tx', 'r1');
    const k3 = deriveAllocationIdempotencyKey(settleKey, 'tx', 'r2');
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
