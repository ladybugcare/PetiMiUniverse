import { dayBoundsFromYmdSaoPaulo } from '../boardingOperational';
import {
  agingOpenAndOverdueTotals,
  summarizeDayOpsFinance,
  unitMatchesSelected,
} from '../hubDayOpsFinanceSummary';
import { reportDayEndIso, reportDayStartIso } from '../hubReportPeriod';

const UNIT_A = '11111111-1111-1111-1111-111111111111';
const UNIT_B = '22222222-2222-2222-2222-222222222222';
const AS_OF = '2026-03-14';

describe('hubDayOpsFinanceSummary (P1-03)', () => {
  it('unitMatchesSelected é estrito (null não entra)', () => {
    expect(unitMatchesSelected(UNIT_A, UNIT_A)).toBe(true);
    expect(unitMatchesSelected(null, UNIT_A)).toBe(false);
    expect(unitMatchesSelected(undefined, UNIT_A)).toBe(false);
    expect(unitMatchesSelected(UNIT_B, UNIT_A)).toBe(false);
  });

  it('day-ops outstanding/overdue bate com aging no mesmo caso (parcial + reembolso + unit null)', () => {
    // Recebível A (unidade): final 100, pago 40, line refund 10 → saldo 70
    // Recebível B (unidade): final 200, pago 0, vencido → saldo 200
    // Recebível C (unit null): final 500, pago 0 → NÃO entra
    const receivables = [
      {
        id: 'rec-partial',
        final_amount: 100,
        due_date: '2026-03-20',
        unit_id: UNIT_A,
      },
      {
        id: 'rec-overdue',
        final_amount: 200,
        due_date: '2026-03-01',
        unit_id: UNIT_A,
      },
      {
        id: 'rec-null-unit',
        final_amount: 500,
        due_date: '2026-03-01',
        unit_id: null,
      },
    ];
    const postedByRec = new Map<string, number>([
      ['rec-partial', 40],
      ['rec-overdue', 0],
      ['rec-null-unit', 0],
    ]);
    // Reembolso de linha já liquidado: reduz o pago líquido efetivo (40−10=30) → saldo 70
    const lineRefundByRec = new Map<string, number>([['rec-partial', 10]]);

    const aging = agingOpenAndOverdueTotals({
      asOfYmd: AS_OF,
      receivables,
      selectedUnitId: UNIT_A,
      postedByRec,
      lineRefundByRec,
    });

    const { from, to } = dayBoundsFromYmdSaoPaulo(AS_OF);
    // Pagamento 22h BRT no dia civil SP (= 01:00Z do dia seguinte)
    const payment22h = '2026-03-15T01:00:00.000Z';
    const dayOps = summarizeDayOpsFinance({
      selectedUnitId: UNIT_A,
      asOfYmd: AS_OF,
      dayFromIso: from,
      dayToIso: to,
      openReceivables: receivables,
      postedByRec,
      lineRefundByRec,
      paymentsInPeriod: [
        { amount: 50, payment_date: payment22h, receivable_id: 'rec-partial' },
        // unit null — não entra
        { amount: 999, payment_date: payment22h, receivable_id: 'rec-null-unit' },
        // fora do dia civil SP (ainda no "dia UTC" antigo)
        {
          amount: 80,
          payment_date: '2026-03-14T01:00:00.000Z', // 22h do dia anterior BRT
          receivable_id: 'rec-overdue',
        },
      ],
      unitByReceivable: new Map([
        ['rec-partial', UNIT_A],
        ['rec-overdue', UNIT_A],
        ['rec-null-unit', null],
      ]),
    });

    // Mesmo saldo que o aging: 70 + 200 = 270 (sem o null-unit 500)
    expect(dayOps.outstanding).toBe(aging.outstanding);
    expect(dayOps.outstanding).toBe(270);
    expect(dayOps.overdue_receivables_count).toBe(aging.overdue_count);
    expect(dayOps.overdue_receivables_total).toBe(aging.overdue_total);
    expect(dayOps.overdue_receivables_count).toBe(1);
    expect(dayOps.overdue_receivables_total).toBe(200);

    // Recebido hoje: só o pagamento 22h BRT da unidade (50); null e fora do dia SP fora
    expect(dayOps.received_today).toBe(50);

    // Bounds do day-ops = bounds do relatório financeiro
    expect(from).toBe(reportDayStartIso(AS_OF));
    expect(to).toBe(reportDayEndIso(AS_OF));
    expect(payment22h >= from && payment22h <= to).toBe(true);
  });

  it('fórmula antiga (final − posted sem line refund) divergiria; balanceDue corrige', () => {
    const posted = 40;
    const lineRefund = 10;
    const final = 100;
    // Antigo day-ops: final − posted = 60 (errado; sobrestima o "pago")
    // Correto: final − (posted − lineRefund) = 70
    const legacy = Math.round((final - posted) * 100) / 100;
    const dayOps = summarizeDayOpsFinance({
      selectedUnitId: UNIT_A,
      asOfYmd: AS_OF,
      dayFromIso: reportDayStartIso(AS_OF),
      dayToIso: reportDayEndIso(AS_OF),
      openReceivables: [
        { id: 'r1', final_amount: final, due_date: '2026-04-01', unit_id: UNIT_A },
      ],
      postedByRec: new Map([['r1', posted]]),
      lineRefundByRec: new Map([['r1', lineRefund]]),
      paymentsInPeriod: [],
      unitByReceivable: new Map(),
    });
    expect(legacy).toBe(60);
    expect(dayOps.outstanding).toBe(70);
  });
});
