/**
 * Detecção pura de divergência origem × item faturado (sem I/O).
 */

import { round2, type SettlementDesiredOriginLine, type SettlementOriginDivergence } from './comandaSettlementTypes.js';

function baseOriginType(ot: string): string {
  return ot.replace(/_adjustment$/, '');
}

/**
 * Sinal P1 (não bloqueante): item já faturado cuja origem (`origin_type:origin_id`) ainda existe
 * no snapshot desejado com quantidade ou valor unitário diferente.
 * Linhas de ajuste (`*_adjustment`) somam à quantidade da origem base.
 */
export function computeOriginDivergence(opts: {
  items: Array<Record<string, unknown>>;
  invoicedItemIds: Set<string>;
  desiredLines: SettlementDesiredOriginLine[];
}): SettlementOriginDivergence[] {
  const desiredByKey = new Map<string, SettlementDesiredOriginLine>();
  for (const row of opts.desiredLines) {
    if (!row.origin_type || !row.origin_id || row.origin_type === 'manual') continue;
    desiredByKey.set(`${row.origin_type}:${row.origin_id}`, row);
  }

  const agg = new Map<string, { qty: number; unit: number | null; invoiced: boolean }>();
  for (const it of opts.items) {
    const ot = it.origin_type as string | null;
    const oid = it.origin_id as string | null;
    if (!ot || !oid || ot === 'manual') continue;
    const key = `${baseOriginType(ot)}:${oid}`;
    const cur = agg.get(key) ?? { qty: 0, unit: null, invoiced: false };
    cur.qty = round2(cur.qty + Number(it.quantity ?? 0));
    if (!ot.endsWith('_adjustment')) cur.unit = Number(it.unit_amount ?? 0);
    if (opts.invoicedItemIds.has(String(it.id))) cur.invoiced = true;
    agg.set(key, cur);
  }

  const out: SettlementOriginDivergence[] = [];
  for (const [key, cur] of agg) {
    if (!cur.invoiced) continue;
    const desired = desiredByKey.get(key);
    if (!desired) continue;
    const qtyDiff = Math.abs(round2(Number(desired.quantity)) - cur.qty) > 0.0001;
    const unitDiff =
      cur.unit != null && Math.abs(round2(Number(desired.unit_amount)) - round2(cur.unit)) > 0.0001;
    if (!qtyDiff && !unitDiff) continue;
    const parts: string[] = [];
    if (qtyDiff) parts.push(`quantidade ${cur.qty} → ${round2(Number(desired.quantity))}`);
    if (unitDiff) {
      parts.push(`valor unitário ${round2(cur.unit as number)} → ${round2(Number(desired.unit_amount))}`);
    }
    out.push({
      origin_key: key,
      message: `Item já faturado difere do serviço de origem (${parts.join('; ')}).`,
    });
  }
  return out;
}
