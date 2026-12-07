import { buildInfinitePayItemsFromReceivableLines } from '../recebeIntentService.js';

describe('buildInfinitePayItemsFromReceivableLines', () => {
  it('cria um item por linha com descritivo', () => {
    const items = buildInfinitePayItemsFromReceivableLines(
      [
        { description: 'Produto Test', quantity: 1, unit_sale_amount: 1, line_total: 1 },
        { description: 'Banho', quantity: 1, unit_sale_amount: 80, line_total: 80 },
      ],
      8100,
      'Cobrança comanda ABC',
    );
    expect(items).toHaveLength(2);
    expect(items[0]?.description).toBe('Produto Test');
    expect(items[1]?.description).toBe('Banho');
    expect(items.reduce((s, it) => s + it.quantity * it.price, 0)).toBe(8100);
  });

  it('inclui quantidade no texto quando qty > 1', () => {
    const items = buildInfinitePayItemsFromReceivableLines(
      [{ description: 'Ração', quantity: 2, unit_sale_amount: 25, line_total: 50 }],
      5000,
      'Fallback',
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.description).toBe('Ração (×2)');
    expect(items[0]?.price).toBe(5000);
  });

  it('usa fallback quando não há linhas', () => {
    const items = buildInfinitePayItemsFromReceivableLines([], 100, 'Cobrança comanda D93BB2A6');
    expect(items).toEqual([
      { quantity: 1, price: 100, description: 'Cobrança comanda D93BB2A6' },
    ]);
  });

  it('ajusta a última linha para bater o total com desconto', () => {
    const items = buildInfinitePayItemsFromReceivableLines(
      [
        { description: 'A', quantity: 1, unit_sale_amount: 60, line_total: 60 },
        { description: 'B', quantity: 1, unit_sale_amount: 40, line_total: 40 },
      ],
      9000, // R$ 90 com desconto de R$ 10
      'Cobrança',
    );
    expect(items.reduce((s, it) => s + it.quantity * it.price, 0)).toBe(9000);
    expect(items.map((i) => i.description)).toEqual(['A', 'B']);
  });

  it('usa unit_sale_amount quando line_total está zerado', () => {
    const items = buildInfinitePayItemsFromReceivableLines(
      [
        { description: 'Banho Premium', quantity: 1, unit_sale_amount: 140, line_total: 0 },
        { description: 'Leva e Traz', quantity: 1, unit_sale_amount: 45, line_total: null },
      ],
      18500,
      'Cobrança comanda X',
    );
    expect(items.map((i) => i.description)).toEqual(['Banho Premium', 'Leva e Traz']);
    expect(items.reduce((s, it) => s + it.quantity * it.price, 0)).toBe(18500);
  });
});
