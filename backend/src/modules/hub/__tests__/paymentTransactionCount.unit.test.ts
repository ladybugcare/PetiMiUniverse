/**
 * Contagem de transações reais vs alocações (top clients / Caixa).
 * Espelha a regra de hubFinancialController.getHubFinanceTopClientsReport.
 */
import { describe, expect, it } from 'vitest';

function countTransactions(
  payments: Array<{ id: string; amount: number; payment_transaction_id: string | null; status: string }>,
): { transactions: number; allocations: number; received: number } {
  const seen = new Set<string>();
  let received = 0;
  let allocations = 0;
  for (const p of payments) {
    if (p.status !== 'posted') continue;
    allocations += 1;
    received += Number(p.amount);
    const key = p.payment_transaction_id ? `tx:${p.payment_transaction_id}` : `pay:${p.id}`;
    seen.add(key);
  }
  return { transactions: seen.size, allocations, received: Math.round(received * 100) / 100 };
}

describe('contagem payment_transaction_id', () => {
  it('histórico NULL + TX distribuída + multi-método + estornada', () => {
    const shared = '11111111-1111-4111-8111-111111111111';
    const rows = [
      { id: 'p-hist', amount: 70, payment_transaction_id: null, status: 'posted' },
      { id: 'p-a', amount: 100, payment_transaction_id: shared, status: 'posted' },
      { id: 'p-b', amount: 100, payment_transaction_id: shared, status: 'posted' },
      { id: 'p-pix', amount: 50, payment_transaction_id: '22222222-2222-4222-8222-222222222222', status: 'posted' },
      { id: 'p-card', amount: 50, payment_transaction_id: '33333333-3333-4333-8333-333333333333', status: 'posted' },
      { id: 'p-rev-a', amount: 20, payment_transaction_id: '44444444-4444-4444-8444-444444444444', status: 'reversed' },
      { id: 'p-rev-b', amount: 20, payment_transaction_id: '44444444-4444-4444-8444-444444444444', status: 'reversed' },
    ];
    const c = countTransactions(rows);
    // hist(1) + shared(1) + pix(1) + card(1) = 4 transações; estornada não conta
    expect(c.transactions).toBe(4);
    expect(c.allocations).toBe(5);
    expect(c.received).toBeCloseTo(370, 2);
  });
});
