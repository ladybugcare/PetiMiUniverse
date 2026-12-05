import {
  allocateCentsLargestRemainder,
  centsToDecimalString,
  computeReceivableFiscalAllocation,
  decimalStringToCents,
  inspectNfcePaymentMethodRule,
  type HubPaymentMethod,
  type PaymentFiscalInput,
  type ReceivableLineFiscalInput,
} from '../contracts/allocation';

/** PRNG determinístico (Mulberry32) para testes de propriedades sem flakiness */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

describe('rateio e arredondamentos em centavos inteiros — exemplos fixos', () => {
  it('converte strings decimais para centavos inteiros exatos sem drift de ponto flutuante', () => {
    expect(decimalStringToCents('19.99')).toBe(1999);
    expect(decimalStringToCents('0,10')).toBe(10);
    expect(decimalStringToCents('123456.78')).toBe(12345678);
    expect(centsToDecimalString(1999)).toBe('19.99');
    expect(centsToDecimalString(5)).toBe('0.05');
    expect(() => decimalStringToCents('10.999')).toThrow();
  });

  it('distribui R$ 10,00 entre 3 itens iguais (R$ 100 cada) sem drift (334 + 333 + 333 = 1000)', () => {
    const out = allocateCentsLargestRemainder(1000, [
      { id: 'c', weightCents: 10000, sortOrder: 2 },
      { id: 'a', weightCents: 10000, sortOrder: 0 },
      { id: 'b', weightCents: 10000, sortOrder: 1 },
    ]);
    expect(out.get('a')).toBe(334);
    expect(out.get('b')).toBe(333);
    expect(out.get('c')).toBe(333);
    expect((out.get('a') ?? 0) + (out.get('b') ?? 0) + (out.get('c') ?? 0)).toBe(1000);
  });

  it('evita dupla aplicação de desconto entre item (nível 1) e cabeçalho (nível 2)', () => {
    const res = computeReceivableFiscalAllocation({
      receivableId: 'rec-1',
      netReceivableCents: 16500, // soma pós-desconto de item = 18000; cabeçalho = 1500
      lines: [
        {
          lineId: 'svc-1',
          sortOrder: 0,
          targetModel: 'nfse',
          grossCents: 15000,
          lineTotalAfterItemDiscountCents: 12000, // itemDiscount = 3000
        },
        {
          lineId: 'prod-1',
          sortOrder: 1,
          targetModel: 'nfce',
          grossCents: 6000,
          lineTotalAfterItemDiscountCents: 6000, // itemDiscount = 0
        },
      ],
      payments: [
        {
          paymentId: 'pay-1',
          paymentDateIso: '2026-12-03',
          createdAtIso: '2026-12-03T10:00:00Z',
          method: 'pix',
          effectiveAmountCents: 16500,
        },
      ],
    });

    expect(res.totalGrossCents).toBe(21000);
    expect(res.totalItemDiscountCents).toBe(3000);
    expect(res.totalHeaderDiscountCents).toBe(1500);
    expect(res.totalNetCents).toBe(16500);
    expect(res.totalPaidAllocatedCents).toBe(16500);
    expect(res.totalUnpaidBalanceCents).toBe(0);

    const nfse = res.documents.find((d) => d.targetModel === 'nfse')!;
    const nfce = res.documents.find((d) => d.targetModel === 'nfce')!;
    // Cabeçalho 1500 rateado 12000/18000 = 1000 (NFS-e) e 6000/18000 = 500 (NFC-e)
    expect(nfse.itemDiscountCents).toBe(3000);
    expect(nfse.headerDiscountCents).toBe(1000);
    expect(nfse.netCents).toBe(11000);
    expect(nfce.itemDiscountCents).toBe(0);
    expect(nfce.headerDiscountCents).toBe(500);
    expect(nfce.netCents).toBe(5500);
  });

  it('preserva pagamentos explícitos antes do pool compartilhado e representa pagamento parcial', () => {
    const res = computeReceivableFiscalAllocation({
      receivableId: 'rec-mixed-partial',
      netReceivableCents: 15000,
      lines: [
        { lineId: 's1', sortOrder: 0, targetModel: 'nfse', grossCents: 10000, lineTotalAfterItemDiscountCents: 10000 },
        { lineId: 'p1', sortOrder: 1, targetModel: 'nfce', grossCents: 5000, lineTotalAfterItemDiscountCents: 5000 },
      ],
      payments: [
        {
          paymentId: 'pay-explicit-nfce',
          paymentDateIso: '2026-12-03',
          createdAtIso: '2026-12-03T10:00:00Z',
          method: 'debit_card',
          effectiveAmountCents: 5000,
          explicitTargetModel: 'nfce',
        },
        {
          paymentId: 'pay-partial-shared',
          paymentDateIso: '2026-12-03',
          createdAtIso: '2026-12-03T10:05:00Z',
          method: 'pix',
          effectiveAmountCents: 4000,
        },
      ],
    });

    const nfce = res.documents.find((d) => d.targetModel === 'nfce')!;
    const nfse = res.documents.find((d) => d.targetModel === 'nfse')!;
    // NFC-e já foi integralmente quitada pelo pagamento explícito; pool vai 100% para NFS-e
    expect(nfce.allocatedPaidCents).toBe(5000);
    expect(nfce.unpaidBalanceCents).toBe(0);
    expect(nfce.payments).toHaveLength(1);
    expect(nfce.payments[0].explicitlyBound).toBe(true);

    expect(nfse.allocatedPaidCents).toBe(4000);
    expect(nfse.unpaidBalanceCents).toBe(6000);
    expect(res.totalUnpaidBalanceCents).toBe(6000);
  });

  it('marca corretamente regras de pagamento pendentes de parecer contábil (Q-V1-03)', () => {
    expect(inspectNfcePaymentMethodRule('pix')).toEqual({
      tPagCodeCandidate: '17',
      ruleStatus: 'standard_sefaz',
    });
    expect(inspectNfcePaymentMethodRule('customer_credit')).toEqual({
      tPagCodeCandidate: null,
      ruleStatus: 'pending_accountant_approval',
    });
    expect(inspectNfcePaymentMethodRule('payment_link')).toEqual({
      tPagCodeCandidate: null,
      ruleStatus: 'pending_accountant_approval',
    });
    expect(inspectNfcePaymentMethodRule('other')).toEqual({
      tPagCodeCandidate: null,
      ruleStatus: 'pending_accountant_approval',
    });

    // Venda mista com dinheiro + troco marca tPagRuleStatus como pending_accountant_approval
    const mixedCashChange = computeReceivableFiscalAllocation({
      receivableId: 'rec-cash-change',
      netReceivableCents: 8000,
      lines: [
        { lineId: 's1', sortOrder: 0, targetModel: 'nfse', grossCents: 5000, lineTotalAfterItemDiscountCents: 5000 },
        { lineId: 'p1', sortOrder: 1, targetModel: 'nfce', grossCents: 3000, lineTotalAfterItemDiscountCents: 3000 },
      ],
      payments: [
        {
          paymentId: 'pay-cash',
          paymentDateIso: '2026-12-03',
          createdAtIso: '2026-12-03T10:00:00Z',
          method: 'cash',
          effectiveAmountCents: 8000,
          tenderedAmountCents: 10000,
          changeAmountCents: 2000,
        },
      ],
    });
    const nfcePay = mixedCashChange.documents.find((d) => d.targetModel === 'nfce')!.payments[0];
    expect(nfcePay.tPagRuleStatus).toBe('pending_accountant_approval');
  });

  it('aceita headerDiscountAppliedCents canônico do G-03 e rejeita divergência', () => {
    const base = {
      receivableId: 'rec-g03',
      netReceivableCents: 9000,
      lines: [
        {
          lineId: 'l1',
          sortOrder: 0,
          targetModel: 'nfse' as const,
          grossCents: 10000,
          lineTotalAfterItemDiscountCents: 10000,
        },
      ],
      payments: [] as const,
    };
    const ok = computeReceivableFiscalAllocation({
      ...base,
      headerDiscountAppliedCents: 1000,
      isComplementaryReceivable: true,
      parentReceivableId: 'rec-parent',
    });
    expect(ok.headerDiscountAppliedCents).toBe(1000);
    expect(ok.isComplementaryReceivable).toBe(true);
    expect(ok.parentReceivableId).toBe('rec-parent');

    expect(() =>
      computeReceivableFiscalAllocation({
        ...base,
        headerDiscountAppliedCents: 999,
      }),
    ).toThrow(/headerDiscountAppliedCents/);
  });

  it('rejeita quando soma dos pagamentos ativos excede líquido do recebível (proteção contra anomalia G-03)', () => {
    expect(() =>
      computeReceivableFiscalAllocation({
        receivableId: 'rec-overpaid',
        netReceivableCents: 5000,
        lines: [
          { lineId: 'p1', sortOrder: 0, targetModel: 'nfce', grossCents: 5000, lineTotalAfterItemDiscountCents: 5000 },
        ],
        payments: [
          {
            paymentId: 'pay-1',
            paymentDateIso: '2026-12-03',
            createdAtIso: '2026-12-03T10:00:00Z',
            method: 'pix',
            effectiveAmountCents: 6000,
          },
        ],
      }),
    ).toThrow(/excede o líquido/);
  });
});

describe('rateio fiscal — testes de propriedades determinísticos (300 cenários gerados)', () => {
  const METHODS: HubPaymentMethod[] = [
    'pix',
    'cash',
    'credit_card',
    'debit_card',
    'transfer',
    'payment_link',
    'customer_credit',
    'other',
  ];

  it('preserva conservação exata ao centavo (drift = 0), não negatividade, ausência de dupla aplicação de desconto e invariância à ordem de entrada', () => {
    const rng = mulberry32(20261203);

    for (let trial = 0; trial < 300; trial++) {
      const lineCount = randInt(rng, 1, 10);
      const lines: ReceivableLineFiscalInput[] = [];
      let sumAfterItem = 0;

      for (let i = 0; i < lineCount; i++) {
        const gross = randInt(rng, 1, 50000);
        const itemDiscount = randInt(rng, 0, gross);
        const afterItem = gross - itemDiscount;
        sumAfterItem += afterItem;
        lines.push({
          lineId: `line-${i}`,
          sortOrder: i,
          targetModel: rng() < 0.5 ? 'nfse' : 'nfce',
          grossCents: gross,
          lineTotalAfterItemDiscountCents: afterItem,
        });
      }

      const headerDiscount = randInt(rng, 0, sumAfterItem);
      const netReceivable = sumAfterItem - headerDiscount;

      // Gera entre 0 e 5 pagamentos cobrindo 0% a 100% do líquido
      const targetPaid = randInt(rng, 0, netReceivable);
      const payCount = targetPaid === 0 ? 0 : randInt(rng, 1, 5);
      const payments: PaymentFiscalInput[] = [];
      let remainingPaid = targetPaid;

      for (let p = 0; p < payCount; p++) {
        const amt =
          p === payCount - 1
            ? remainingPaid
            : randInt(rng, 0, remainingPaid);
        remainingPaid -= amt;
        if (amt === 0) continue;
        payments.push({
          paymentId: `pay-${p}`,
          paymentDateIso: '2026-12-03',
          createdAtIso: `2026-12-03T10:0${p}:00Z`,
          method: METHODS[randInt(rng, 0, METHODS.length - 1)],
          effectiveAmountCents: amt,
        });
      }

      const res = computeReceivableFiscalAllocation({
        receivableId: `trial-${trial}`,
        netReceivableCents: netReceivable,
        lines,
        payments,
      });

      // Propriedade 1: Conservação exata no recebível (zero tolerância de R$ 0,01!)
      expect(
        res.totalGrossCents - res.totalItemDiscountCents - res.totalHeaderDiscountCents,
      ).toBe(res.totalNetCents);
      expect(res.totalNetCents).toBe(netReceivable);
      expect(res.totalPaidAllocatedCents).toBe(targetPaid);
      expect(res.totalPaidAllocatedCents + res.totalUnpaidBalanceCents).toBe(netReceivable);

      // Propriedade 2: Conservação exata por documento e por item
      let docsGross = 0;
      let docsItemDisc = 0;
      let docsHeaderDisc = 0;
      let docsNet = 0;
      let docsPaid = 0;

      for (const doc of res.documents) {
        expect(doc.grossCents - doc.itemDiscountCents - doc.headerDiscountCents).toBe(doc.netCents);
        expect(doc.allocatedPaidCents).toBeGreaterThanOrEqual(0);
        expect(doc.allocatedPaidCents).toBeLessThanOrEqual(doc.netCents);
        expect(doc.allocatedPaidCents + doc.unpaidBalanceCents).toBe(doc.netCents);

        let linesNet = 0;
        for (const l of doc.lines) {
          expect(l.grossCents - l.itemDiscountCents - l.headerDiscountCents).toBe(l.netCents);
          expect(l.netCents).toBeGreaterThanOrEqual(0);
          expect(l.totalDiscountCents).toBe(l.itemDiscountCents + l.headerDiscountCents);
          linesNet += l.netCents;
        }
        expect(linesNet).toBe(doc.netCents);

        docsGross += doc.grossCents;
        docsItemDisc += doc.itemDiscountCents;
        docsHeaderDisc += doc.headerDiscountCents;
        docsNet += doc.netCents;
        docsPaid += doc.allocatedPaidCents;
      }

      expect(docsGross).toBe(res.totalGrossCents);
      expect(docsItemDisc).toBe(res.totalItemDiscountCents);
      expect(docsHeaderDisc).toBe(res.totalHeaderDiscountCents);
      expect(docsNet).toBe(netReceivable);
      expect(docsPaid).toBe(targetPaid);

      // Propriedade 3: Invariância à ordem de entrada (linhas e pagamentos invertidos produzem resultado idêntico)
      const reversedRes = computeReceivableFiscalAllocation({
        receivableId: `trial-${trial}`,
        netReceivableCents: netReceivable,
        lines: [...lines].reverse(),
        payments: [...payments].reverse(),
      });
      expect(reversedRes).toEqual(res);
    }
  });
});
