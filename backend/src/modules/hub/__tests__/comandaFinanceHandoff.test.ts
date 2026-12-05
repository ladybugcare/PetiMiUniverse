import {
  canHandoffExistingReceivables,
  computeBalanceDueFromParts,
  computeConsumedHeaderDiscountForReceivables,
  collectReceivableNetSnapshotFlags,
  floorConsumedHeaderDiscountForLegacyBackfill,
  isAmbiguousLegacyHeaderDiscount,
  isReceivableNetSnapshotTrusted,
  formatHandoffResultForNotes,
  isSkippableLeavePendingHandoffCode,
  isSkippableLeavePendingHandoffError,
  openLinesHeaderDiscount,
} from '../comandaFinanceHandoff';

describe('openLinesHeaderDiscount / computeBalanceDueFromParts', () => {
  it('Banho 80 + Hidratação 25 − desconto fixo 10 → saldo 95', () => {
    expect(
      computeBalanceDueFromParts({
        openLinesTotal: 105,
        allLinesTotal: 105,
        headerDiscount: 10,
        openItemsCount: 2,
        allItemsCount: 2,
        receivableResidual: 0,
      }),
    ).toBe(95);
  });

  it('orçamento sem desconto mantém saldo = soma das linhas', () => {
    expect(
      computeBalanceDueFromParts({
        openLinesTotal: 105,
        allLinesTotal: 105,
        headerDiscount: 0,
        openItemsCount: 2,
        allItemsCount: 2,
        receivableResidual: 0,
      }),
    ).toBe(105);
  });

  it('pagamento parcial: residual do recebível parte do líquido 95', () => {
    expect(
      computeBalanceDueFromParts({
        openLinesTotal: 0,
        allLinesTotal: 105,
        headerDiscount: 10,
        openItemsCount: 0,
        allItemsCount: 2,
        receivableResidual: 45,
      }),
    ).toBe(45);
  });

  it('rateia desconto quando só parte das linhas permanece aberta', () => {
    expect(
      openLinesHeaderDiscount({
        openLinesTotal: 25,
        allLinesTotal: 105,
        headerDiscount: 10,
        openItemsCount: 1,
        allItemsCount: 2,
      }),
    ).toBe(2.38);
    expect(
      computeBalanceDueFromParts({
        openLinesTotal: 25,
        allLinesTotal: 105,
        headerDiscount: 10,
        openItemsCount: 1,
        allItemsCount: 2,
        receivableResidual: 70,
      }),
    ).toBe(92.62);
  });
});

describe('canHandoffExistingReceivables', () => {
  it('true quando itens já faturados e há saldo em recebível', () => {
    expect(
      canHandoffExistingReceivables({
        open_item_ids: [],
        active_receivable_ids: ['recv-1'],
        balance_due: 100,
      }),
    ).toBe(true);
  });

  it('false quando ainda há itens em aberto', () => {
    expect(
      canHandoffExistingReceivables({
        open_item_ids: ['item-a'],
        active_receivable_ids: [],
        balance_due: 190,
      }),
    ).toBe(false);
  });

  it('false quando saldo quitado', () => {
    expect(
      canHandoffExistingReceivables({
        open_item_ids: [],
        active_receivable_ids: ['recv-1'],
        balance_due: 0,
      }),
    ).toBe(false);
  });
});

describe('isSkippableLeavePendingHandoffError', () => {
  it('reconhece erros sem valor a faturar', () => {
    expect(isSkippableLeavePendingHandoffError('Não há itens em aberto para faturar')).toBe(true);
    expect(isSkippableLeavePendingHandoffError('Não há itens em aberto para enviar ao financeiro')).toBe(true);
    expect(isSkippableLeavePendingHandoffError('Nenhum recebível gerado (valores zerados)')).toBe(true);
    expect(isSkippableLeavePendingHandoffError('Operação ainda não concluída — sincronize')).toBe(true);
  });

  it('não ignora falhas reais', () => {
    expect(isSkippableLeavePendingHandoffError('Comanda não está aberta')).toBe(false);
  });
});

describe('isSkippableLeavePendingHandoffCode / formatHandoffResultForNotes', () => {
  it('classifica códigos de conferência como skippáveis', () => {
    expect(isSkippableLeavePendingHandoffCode('OPERATIONAL_NOT_READY')).toBe(true);
    expect(isSkippableLeavePendingHandoffCode('SYNC_NOT_READY')).toBe(true);
    expect(isSkippableLeavePendingHandoffCode('NO_OPEN_ITEMS')).toBe(true);
    expect(isSkippableLeavePendingHandoffCode('COMMISSION_EXECUTOR_REQUIRED')).toBe(false);
  });

  it('formata notes com id curto + código', () => {
    expect(
      formatHandoffResultForNotes({
        comandaId: 'abcdef12-3456-7890',
        code: 'OPERATIONAL_NOT_READY',
        error: 'Operação ainda não concluída',
      }),
    ).toBe('abcdef12:OPERATIONAL_NOT_READY:Operação ainda não concluída');
  });
});

describe('computeConsumedHeaderDiscountForReceivables / openLinesHeaderDiscount (G-03)', () => {
  it('ignora descontos por item (já abatidos em original_amount), ajustes manuais posteriores, devoluções e complementares', () => {
    const manualAdjs = new Map<string, number>([['rec-legacy', 7]]);
    const consumed = computeConsumedHeaderDiscountForReceivables(
      [
        // Recebível novo com header_discount_applied explícito
        {
          id: 'rec-explicit',
          status: 'paid',
          original_amount: 100, // item de 120 com desconto por item de 20 já refletido aqui
          final_amount: 85,
          header_discount_applied: 10,
          returned_amount: 5,
        },
        // Recebível legado pré-194: original 100, net_at_sale 88, ajuste manual posterior de 7 -> cabeçalho = 5
        {
          id: 'rec-legacy',
          status: 'paid',
          original_amount: 100,
          final_amount: 88,
          net_amount_at_sale: 88,
          returned_amount: 0,
        },
        // Complementar: nunca consome desconto de cabeçalho
        {
          id: 'rec-comp',
          status: 'pending',
          parent_receivable_id: 'rec-explicit',
          original_amount: 40,
          final_amount: 40,
          header_discount_applied: 0,
        },
        // Cancelado sem devolução: não consome desconto
        {
          id: 'rec-cancelled',
          status: 'cancelled',
          returned_amount: 0,
          original_amount: 50,
          final_amount: 40,
          header_discount_applied: 10,
        },
      ],
      manualAdjs,
    );
    expect(consumed).toBe(15);
  });

  it('evita desconto fantasma em adicional pós-fechamento e evita divergência de centavos', () => {
    // Comanda original: 100 com desconto de cabeçalho 10 (total 90) já pago.
    // Reaberta com adicional de 25 -> consumedHeaderDiscount = 10 -> restante de desconto = 0 -> saldo = 25,00.
    expect(
      openLinesHeaderDiscount({
        openLinesTotal: 25,
        allLinesTotal: 125,
        headerDiscount: 10,
        openItemsCount: 1,
        allItemsCount: 2,
        consumedHeaderDiscount: 10,
      }),
    ).toBe(0);

    // Rateio parcial sem divergência de centavos: 3 itens de R$ 33,33 (total 99,99) com desconto 10,00.
    // Faturados 2 itens consumindo 6,67 -> último item consome exatamente 3,33 (6,67 + 3,33 = 10,00).
    expect(
      openLinesHeaderDiscount({
        openLinesTotal: 33.33,
        allLinesTotal: 99.99,
        headerDiscount: 10,
        openItemsCount: 1,
        allItemsCount: 3,
        consumedHeaderDiscount: 6.67,
      }),
    ).toBe(3.33);
  });

  it('piso legacy: hdr=0 ambíguo com itens já faturados não reabre desconto para adicionais', () => {
    const legacyRecs = [
      {
        id: 'rec-ambiguous',
        status: 'pending',
        original_amount: 105,
        final_amount: 105,
        net_amount_at_sale: 105,
        header_discount_applied: 0,
        returned_amount: 0,
      },
    ];
    const derived = computeConsumedHeaderDiscountForReceivables(legacyRecs);
    expect(derived).toBe(0);
    const floored = floorConsumedHeaderDiscountForLegacyBackfill({
      consumedFromReceivables: derived,
      headerDiscount: 10,
      receivables: legacyRecs,
      invoicedLinesTotal: 105,
    });
    expect(floored).toBe(10);
    expect(
      openLinesHeaderDiscount({
        openLinesTotal: 25,
        allLinesTotal: 130,
        headerDiscount: 10,
        openItemsCount: 1,
        allItemsCount: 2,
        consumedHeaderDiscount: floored,
      }),
    ).toBe(0);
  });

  it('piso legacy: não altera quando há header_discount_applied explícito', () => {
    const recs = [
      {
        id: 'rec-explicit',
        status: 'paid',
        original_amount: 100,
        final_amount: 90,
        header_discount_applied: 10,
        returned_amount: 0,
      },
    ];
    const derived = computeConsumedHeaderDiscountForReceivables(recs);
    expect(derived).toBe(10);
    expect(
      floorConsumedHeaderDiscountForLegacyBackfill({
        consumedFromReceivables: derived,
        headerDiscount: 10,
        receivables: recs,
        invoicedLinesTotal: 100,
      }),
    ).toBe(10);
  });

  it('D1: snapshot net inconsistente não é confiável e não alimenta derivado silencioso', () => {
    const broken = {
      id: 'rec-d1',
      status: 'paid',
      original_amount: 140,
      final_amount: 140,
      net_amount_at_sale: 80,
      returned_amount: 0,
      header_discount_applied: 0,
    };
    expect(isReceivableNetSnapshotTrusted(broken)).toBe(false);
    expect(collectReceivableNetSnapshotFlags([broken])).toEqual([
      expect.objectContaining({ code: 'D1_NET_SNAPSHOT_INCONSISTENT', receivable_id: 'rec-d1' }),
    ]);
    // Usa final+returned (140), não o net quebrado (80) → derivado 0, não 60 fantasma.
    expect(computeConsumedHeaderDiscountForReceivables([broken])).toBe(0);
  });

  it('D7 ambíguo: isAmbiguousLegacyHeaderDiscount true quando piso engole o header', () => {
    const legacyRecs = [
      {
        id: 'rec-amb',
        status: 'paid',
        original_amount: 105,
        final_amount: 105,
        net_amount_at_sale: 105,
        header_discount_applied: 0,
        returned_amount: 0,
      },
    ];
    const derived = computeConsumedHeaderDiscountForReceivables(legacyRecs);
    expect(
      isAmbiguousLegacyHeaderDiscount({
        consumedFromReceivables: derived,
        headerDiscount: 10,
        receivables: legacyRecs,
        invoicedLinesTotal: 105,
      }),
    ).toBe(true);
  });
});
