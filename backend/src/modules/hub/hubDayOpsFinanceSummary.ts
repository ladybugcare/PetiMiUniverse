/**
 * Resumo financeiro do day-ops alinhado ao Financeiro (aging / recebimentos).
 * Unidade estrita · saldo via balanceDue · dia civil America/Sao_Paulo.
 */

import { balanceDue, round2Money } from './hubReceivableFinancialBalance';

/** Unidade estrita (igual ao relatório financeiro): null NÃO entra na unidade selecionada. */
export function unitMatchesSelected(
  rowUnitId: string | null | undefined,
  selectedUnitId: string,
): boolean {
  return rowUnitId === selectedUnitId;
}

export type DayOpsOpenReceivable = {
  id: string;
  final_amount: number | null;
  due_date: string | null;
  unit_id?: string | null;
};

export type DayOpsPaymentRow = {
  amount: number | null;
  payment_date: string | null;
  receivable_id: string;
};

export type DayOpsFinanceSummary = {
  outstanding: number;
  overdue_receivables_count: number;
  overdue_receivables_total: number;
  received_today: number;
};

/**
 * Calcula outstanding / vencido / recebido hoje com a mesma semântica do aging
 * (`balanceDue`) e do relatório de recebimentos (unidade estrita + bounds SP).
 */
export function summarizeDayOpsFinance(input: {
  selectedUnitId: string;
  asOfYmd: string;
  dayFromIso: string;
  dayToIso: string;
  openReceivables: DayOpsOpenReceivable[];
  postedByRec: Map<string, number>;
  lineRefundByRec: Map<string, number>;
  paymentsInPeriod: DayOpsPaymentRow[];
  unitByReceivable: Map<string, string | null>;
}): DayOpsFinanceSummary {
  const { selectedUnitId, asOfYmd, dayFromIso, dayToIso } = input;

  let outstanding = 0;
  let overdueCount = 0;
  let overdueTotal = 0;

  for (const rec of input.openReceivables) {
    if (!unitMatchesSelected(rec.unit_id, selectedUnitId)) continue;
    const amount = balanceDue({
      finalAmount: Number(rec.final_amount ?? 0),
      postedPayments: input.postedByRec.get(rec.id) ?? 0,
      lineRefundsAlreadyPaidOut: input.lineRefundByRec.get(rec.id) ?? 0,
    });
    if (amount <= 0.009) continue;
    outstanding = round2Money(outstanding + amount);
    if (rec.due_date && String(rec.due_date) < asOfYmd) {
      overdueCount += 1;
      overdueTotal = round2Money(overdueTotal + amount);
    }
  }

  let received_today = 0;
  for (const p of input.paymentsInPeriod) {
    const payDate = String(p.payment_date ?? '');
    if (payDate < dayFromIso || payDate > dayToIso) continue;
    const u = input.unitByReceivable.get(p.receivable_id);
    if (!unitMatchesSelected(u, selectedUnitId)) continue;
    received_today = round2Money(received_today + Number(p.amount ?? 0));
  }

  return {
    outstanding,
    overdue_receivables_count: overdueCount,
    overdue_receivables_total: overdueTotal,
    received_today,
  };
}

/**
 * Aging simplificado (só totais open + overdue) — espelho do que o day-ops
 * precisa bater com `getHubFinanceAgingReport` no mesmo as_of / unidade.
 */
export function agingOpenAndOverdueTotals(input: {
  asOfYmd: string;
  receivables: Array<{
    id: string;
    final_amount: number | null;
    due_date: string | null;
    unit_id: string | null;
  }>;
  selectedUnitId: string;
  postedByRec: Map<string, number>;
  lineRefundByRec: Map<string, number>;
}): { outstanding: number; overdue_count: number; overdue_total: number } {
  let outstanding = 0;
  let overdue_count = 0;
  let overdue_total = 0;
  for (const rec of input.receivables) {
    if (!unitMatchesSelected(rec.unit_id, input.selectedUnitId)) continue;
    const amount = balanceDue({
      finalAmount: Number(rec.final_amount ?? 0),
      postedPayments: input.postedByRec.get(rec.id) ?? 0,
      lineRefundsAlreadyPaidOut: input.lineRefundByRec.get(rec.id) ?? 0,
    });
    if (amount <= 0.009) continue;
    outstanding = round2Money(outstanding + amount);
    if (rec.due_date && String(rec.due_date) < input.asOfYmd) {
      overdue_count += 1;
      overdue_total = round2Money(overdue_total + amount);
    }
  }
  return { outstanding, overdue_count, overdue_total };
}
