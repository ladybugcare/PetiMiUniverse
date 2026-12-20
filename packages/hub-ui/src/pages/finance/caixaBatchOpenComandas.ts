import type { HubFinanceDayBoardItem } from '../../api/hubFinancialApi';
import type { HubComandaDetailResponse, HubComandaOriginType } from '../../api/hubComandaApi';
import {
  dayBoardItemToBatchChargeItem,
  isDayBoardBatchSelectable,
  type BatchChargeItem,
} from './batchChargeItems';

export type DayBoardComandaOrigin = {
  origin_type: 'appointment' | 'grooming_session' | 'encounter' | 'boarding_reservation' | 'quote';
  origin_id: string;
};

export function resolveDayBoardComandaOrigin(item: HubFinanceDayBoardItem): DayBoardComandaOrigin | null {
  if (item.origin_type === 'hospitalization') {
    if (item.billing_origin_type && item.billing_origin_id) {
      return { origin_type: item.billing_origin_type, origin_id: item.billing_origin_id };
    }
    return null;
  }
  if (
    item.origin_type === 'appointment' ||
    item.origin_type === 'grooming_session' ||
    item.origin_type === 'encounter' ||
    item.origin_type === 'boarding_reservation' ||
    item.origin_type === 'quote'
  ) {
    return {
      origin_type: item.origin_type,
      origin_id: item.origin_id,
    };
  }
  return null;
}

function hasClosedReceivableWithoutCharge(item: HubFinanceDayBoardItem): boolean {
  const status = item.billing.receivable_status;
  return status === 'paid' || status === 'cancelled' || status === 'refunded';
}

/** Linha do caixa sem comanda que o botão «Abrir» consegue transformar em comanda. */
export function isCaixaUnopenedComandaSelectable(item: HubFinanceDayBoardItem): boolean {
  if (item.billing.comanda_id) return false;
  if (isDayBoardBatchSelectable(item)) return false;
  if (item.coverage_kind === 'series_pending') return false;
  if (hasClosedReceivableWithoutCharge(item)) return false;
  if (item.operational_status === 'cancelled' || item.operational_status === 'no_show') return false;
  if (item.coverage_kind === 'series_invoice' && item.series_invoice_comanda_id) return true;
  return resolveDayBoardComandaOrigin(item) != null;
}

/** Seleção do caixa: cobranças já elegíveis ao lote e atendimentos ainda sem comanda. */
export function isCaixaDayBoardBatchSelectable(item: HubFinanceDayBoardItem): boolean {
  return isDayBoardBatchSelectable(item) || isCaixaUnopenedComandaSelectable(item);
}

export function dayBoardItemLabel(item: HubFinanceDayBoardItem): string {
  const who = item.pet?.name || item.guardian?.full_name;
  const what =
    item.services?.length > 0
      ? item.services.map((s) => s.name).join(', ')
      : item.origin_label || 'Atendimento';
  return who ? `${who} · ${what}` : what;
}

export function unopenedGuardianItems(items: HubFinanceDayBoardItem[]): Array<{ guardianId: string | null }> {
  return items.map((item) => ({
    guardianId: item.guardian_id ?? item.guardian?.id ?? null,
  }));
}

export function batchItemFromOpenedComanda(
  item: HubFinanceDayBoardItem,
  detail: HubComandaDetailResponse,
): BatchChargeItem | null {
  const comanda = detail.comanda as Record<string, unknown>;
  const comandaId = comanda.id != null ? String(comanda.id) : '';
  if (!comandaId) return null;
  const status = String(comanda.status ?? 'aberta');
  if (status && status !== 'aberta') return null;

  const activeReceivableId = detail.active_receivable_ids?.[0] ?? null;
  const balance =
    typeof detail.balance_due === 'number' && Number.isFinite(detail.balance_due)
      ? Math.max(0, detail.balance_due)
      : Math.max(0, Number(comanda.total_amount ?? item.estimated_amount ?? 0));
  const title =
    item.services?.length > 0
      ? item.services.map((s) => s.name).join(', ')
      : item.origin_label || 'Sem itens';
  const guardianFromComanda = typeof comanda.guardian_id === 'string' ? comanda.guardian_id : null;

  return {
    kind: activeReceivableId ? 'receivable' : 'comanda',
    id: activeReceivableId ?? comandaId,
    comandaId,
    receivableId: activeReceivableId,
    title,
    amount: balance,
    dueDate: null,
    tone: 'none',
    petLabel: item.pet?.name ?? 'Tutor',
    guardianId: item.guardian_id ?? item.guardian?.id ?? guardianFromComanda,
    originLabel: item.origin_label ?? null,
    visitKey: null,
  };
}

export function batchItemFromSeriesInvoice(item: HubFinanceDayBoardItem): BatchChargeItem | null {
  const comandaId = item.series_invoice_comanda_id;
  if (!comandaId) return null;
  return {
    kind: 'comanda',
    id: comandaId,
    comandaId,
    receivableId: null,
    title:
      item.services?.length > 0
        ? item.services.map((s) => s.name).join(', ')
        : item.origin_label || 'Fatura',
    amount: Math.max(0, Number(item.billing.receivable_amount ?? item.estimated_amount ?? 0)),
    dueDate: item.billing.due_date ?? null,
    tone: 'none',
    petLabel: item.pet?.name ?? 'Tutor',
    guardianId: item.guardian_id ?? item.guardian?.id ?? null,
    originLabel: item.origin_label ?? null,
    visitKey: null,
  };
}

export function dedupeBatchChargeItems(items: BatchChargeItem[]): BatchChargeItem[] {
  const seen = new Set<string>();
  const out: BatchChargeItem[] = [];
  for (const item of items) {
    const key = item.comandaId ? `c:${item.comandaId}` : `${item.kind}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export type OpenSelectedComandasResult = {
  opened: Array<{ item: HubFinanceDayBoardItem; batch: BatchChargeItem }>;
  failures: Array<{ item: HubFinanceDayBoardItem; message: string }>;
};

export async function openUnopenedDayBoardComandas(
  items: HubFinanceDayBoardItem[],
  open: (origin: DayBoardComandaOrigin & { origin_type: HubComandaOriginType }) => Promise<HubComandaDetailResponse>,
  concurrency = 3,
): Promise<OpenSelectedComandasResult> {
  const opened: OpenSelectedComandasResult['opened'] = [];
  const failures: OpenSelectedComandasResult['failures'] = [];

  const results = await mapWithConcurrency(items, concurrency, async (item) => {
    if (item.coverage_kind === 'series_invoice' && item.series_invoice_comanda_id) {
      const batch = batchItemFromSeriesInvoice(item);
      if (!batch) {
        return { item, error: 'Não foi possível identificar a fatura da série.' };
      }
      return { item, batch };
    }
    const origin = resolveDayBoardComandaOrigin(item);
    if (!origin) {
      return { item, error: 'Não foi possível determinar a origem da comanda para esta internação.' };
    }
    try {
      const detail = await open(origin);
      const batch = batchItemFromOpenedComanda(item, detail);
      if (!batch) {
        return { item, error: 'A comanda aberta não está disponível para cobrança.' };
      }
      return { item, batch };
    } catch (error) {
      return { item, error: (error as Error)?.message || 'Erro ao abrir comanda' };
    }
  });

  for (const result of results) {
    if ('batch' in result && result.batch) {
      opened.push({ item: result.item, batch: result.batch });
    } else {
      failures.push({
        item: result.item,
        message: 'error' in result && result.error ? result.error : 'Erro ao abrir comanda',
      });
    }
  }

  return { opened, failures };
}

/** Copia as linhas selecionadas com o id da comanda recém-aberta, para o agrupamento por visita. */
export function withOpenedComandaIds(
  items: HubFinanceDayBoardItem[],
  opened: OpenSelectedComandasResult['opened'],
): HubFinanceDayBoardItem[] {
  const byKey = new Map(
    opened.map((row) => [`${row.item.origin_type}:${row.item.origin_id}`, row.batch.comandaId]),
  );
  return items.map((item) => {
    const comandaId = byKey.get(`${item.origin_type}:${item.origin_id}`);
    if (!comandaId || item.billing.comanda_id) return item;
    return {
      ...item,
      billing: {
        ...item.billing,
        comanda_id: comandaId,
        comanda_status: 'aberta',
      },
    };
  });
}

export function existingBatchItemsFromSelection(items: HubFinanceDayBoardItem[]): BatchChargeItem[] {
  return items
    .filter((item) => !isCaixaUnopenedComandaSelectable(item))
    .map(dayBoardItemToBatchChargeItem)
    .filter((item): item is BatchChargeItem => Boolean(item));
}
