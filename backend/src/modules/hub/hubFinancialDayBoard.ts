import type { DayBoardBilling } from './boardingBilling';
import { isGroomingServiceOperationallyDone } from './groomingStages';

export function isDayBoardOperationallyComplete(originType: string, operationalStatus: string): boolean {
  switch (originType) {
    case 'appointment':
      return operationalStatus === 'done' || operationalStatus === 'paid';
    case 'grooming_session':
      // Alinhado à comanda: Pronto (e legado entregue/encerrado) = serviço concluído.
      return isGroomingServiceOperationallyDone(operationalStatus);
    case 'encounter':
      return operationalStatus === 'completed';
    case 'boarding_reservation':
      return operationalStatus === 'checked_out';
    case 'hospitalization':
      return (
        operationalStatus === 'discharged' ||
        operationalStatus === 'death' ||
        operationalStatus === 'transferred'
      );
    case 'quote':
    case 'manual':
      return true;
    default:
      return true;
  }
}

export function isDayBoardPaidAndComplete(
  originType: string,
  operationalStatus: string,
  receivableStatus: DayBoardBilling['receivable_status']
): boolean {
  if (receivableStatus === 'refunded' || receivableStatus === 'cancelled') {
    return isDayBoardOperationallyComplete(originType, operationalStatus);
  }
  return receivableStatus === 'paid' && isDayBoardOperationallyComplete(originType, operationalStatus);
}

export function pickActiveReceivableId(statusesWithIds: Array<{ id: string; status: string }>): string | null {
  const pending = statusesWithIds.find((r) => r.status === 'pending');
  if (pending) return pending.id;
  const partial = statusesWithIds.find((r) => r.status === 'partially_paid');
  if (partial) return partial.id;
  const paid = statusesWithIds.find((r) => r.status === 'paid');
  if (paid) return paid.id;
  const refunded = statusesWithIds.find((r) => r.status === 'refunded');
  if (refunded) return refunded.id;
  const cancelled = statusesWithIds.find((r) => r.status === 'cancelled');
  return cancelled?.id ?? null;
}

export function matchesFinanceiroDayBoardScope(billing: DayBoardBilling): boolean {
  // Reembolso/cancelamento não é conta a receber — mesmo com handoff da comanda.
  if (billing.receivable_status === 'refunded' || billing.receivable_status === 'cancelled') {
    return false;
  }
  if (billing.finance_handoff_at) return true;
  if (billing.receivable_status === 'pending' || billing.receivable_status === 'partially_paid') return true;
  return false;
}

/** Gestão de cobrança (CADMIN): somente itens com recebível quitado e com recebível ativo para gerir. */
export function matchesPaidDayBoardScope(billing: DayBoardBilling): boolean {
  return billing.receivable_status === 'paid' && Boolean(billing.active_receivable_id);
}

/** Contas a receber: ignora títulos/estimativas com valor efetivo zerado. */
export function hasFinanceiroChargeableAmount(opts: {
  estimated_amount: number;
  billing: DayBoardBilling;
}): boolean {
  // Preferir saldo da comanda (abertos + residual) quando disponível.
  const comandaBal = Number(opts.billing.comanda_balance_due ?? NaN);
  if (Number.isFinite(comandaBal) && opts.billing.comanda_id) {
    return comandaBal > 0.009;
  }
  const recvAmt = Number(opts.billing.receivable_amount ?? 0);
  if (
    opts.billing.receivable_status === 'pending' ||
    opts.billing.receivable_status === 'partially_paid'
  ) {
    return recvAmt > 0.009 || Number(opts.billing.unbilled_amount ?? 0) > 0.009;
  }
  return Number(opts.estimated_amount ?? 0) > 0.009;
}

export function aggregateReceivableStatus(
  statuses: string[],
): 'pending' | 'partially_paid' | 'paid' | 'cancelled' | 'refunded' | null {
  if (statuses.length === 0) return null;
  if (statuses.some((s) => s === 'pending')) return 'pending';
  if (statuses.some((s) => s === 'partially_paid')) return 'partially_paid';
  if (statuses.some((s) => s === 'paid')) return 'paid';
  if (statuses.some((s) => s === 'refunded')) return 'refunded';
  if (statuses.every((s) => s === 'cancelled')) return 'cancelled';
  return null;
}
