import { computeReceivableFiscalAllocation } from '../contracts/allocation';

describe('G-03 header_discount_applied known vs zero', () => {
  const baseLines = [
    {
      lineId: 'l1',
      targetModel: 'nfse' as const,
      grossCents: 10000,
      lineTotalAfterItemDiscountCents: 10000,
      quantity: 1,
      sortOrder: 0,
    },
  ];

  it('known=true com zero canônico é “sem desconto de cabeçalho”', () => {
    const result = computeReceivableFiscalAllocation({
      receivableId: 'r1',
      netReceivableCents: 10000,
      headerDiscountAppliedCents: 0,
      headerDiscountAppliedKnown: true,
      lines: baseLines,
      payments: [],
    });
    expect(result.headerDiscountAppliedKnown).toBe(true);
    expect(result.headerDiscountAppliedCents).toBe(0);
    expect(result.totalHeaderDiscountCents).toBe(0);
  });

  it('known=false com zero NÃO força divergência e marca lacuna histórica', () => {
    const result = computeReceivableFiscalAllocation({
      receivableId: 'r1',
      netReceivableCents: 10000,
      headerDiscountAppliedCents: 0,
      headerDiscountAppliedKnown: false,
      lines: baseLines,
      payments: [],
    });
    expect(result.headerDiscountAppliedKnown).toBe(false);
    expect(result.headerDiscountAppliedCents).toBe(0);
  });

  it('known=true com valor divergente das linhas falha', () => {
    expect(() =>
      computeReceivableFiscalAllocation({
        receivableId: 'r1',
        netReceivableCents: 9000,
        headerDiscountAppliedCents: 0,
        headerDiscountAppliedKnown: true,
        lines: baseLines,
        payments: [],
      }),
    ).toThrow(/headerDiscountAppliedCents/);
  });
});
