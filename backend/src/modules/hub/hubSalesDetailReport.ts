/**
 * Descritivo de vendas — lista linha a linha o que foi cobrado no período.
 * Mesma competência dos relatórios comerciais (data da cobrança).
 */

import { commercialCompetenceYmd } from './hubSaleDatePolicy.js';
import {
  fetchAllSupabaseRows,
  loadCommercialPeriodBundle,
  round2Report,
  type ReceivableHeaderRow,
  type SaleLineRow,
} from './hubReportCommercialNet.js';

export const SALES_DETAIL_MAX_ITEMS = 5000;

export type SalesDetailHeader = {
  id: string;
  created_at: string;
  competence_date?: string | null;
  status: string;
  guardian_id: string | null;
  guardian_name: string | null;
};

export type SalesDetailLine = {
  id: string;
  receivable_id: string;
  line_kind: string | null;
  description: string | null;
  quantity: number | string | null;
  line_total: number | string | null;
  pet_id?: string | null;
  pet_name?: string | null;
};

export type SalesDetailItem = {
  line_id: string;
  receivable_id: string;
  sale_date: string | null;
  sold_at: string;
  guardian_id: string | null;
  guardian_name: string | null;
  pet_id: string | null;
  pet_name: string | null;
  description: string;
  line_kind: string | null;
  quantity: number;
  line_total: number;
  status: string;
};

export type SalesDetailReport = {
  period: { from: string; to: string };
  competence: { sales: string };
  summary: {
    receivables_count: number;
    lines_count: number;
    quantity: number;
    total: number;
    truncated: boolean;
  };
  items: SalesDetailItem[];
  notes: string;
};

function asNumber(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function buildSalesDetailReport(opts: {
  fromYmd: string;
  toYmd: string;
  headers: SalesDetailHeader[];
  lines: SalesDetailLine[];
  maxItems?: number;
}): SalesDetailReport {
  const headerById = new Map(opts.headers.map((h) => [h.id, h]));
  const items: SalesDetailItem[] = [];

  for (const line of opts.lines) {
    const header = headerById.get(line.receivable_id);
    if (!header) continue;
    const quantity = round2Report(asNumber(line.quantity));
    const lineTotal = round2Report(asNumber(line.line_total));
    items.push({
      line_id: line.id,
      receivable_id: header.id,
      sale_date: commercialCompetenceYmd(header),
      sold_at: header.created_at,
      guardian_id: header.guardian_id,
      guardian_name: header.guardian_name,
      pet_id: line.pet_id ?? null,
      pet_name: line.pet_name ?? null,
      description: String(line.description ?? '').trim() || 'Item',
      line_kind: line.line_kind,
      quantity,
      line_total: lineTotal,
      status: header.status,
    });
  }

  items.sort((a, b) => {
    const dateCmp = String(a.sale_date ?? '').localeCompare(String(b.sale_date ?? ''));
    if (dateCmp !== 0) return dateCmp;
    const timeCmp = String(a.sold_at).localeCompare(String(b.sold_at));
    if (timeCmp !== 0) return timeCmp;
    const recCmp = a.receivable_id.localeCompare(b.receivable_id);
    if (recCmp !== 0) return recCmp;
    return a.description.localeCompare(b.description, 'pt-BR');
  });

  const receivableIds = new Set(items.map((row) => row.receivable_id));
  const quantity = round2Report(items.reduce((acc, row) => acc + row.quantity, 0));
  const total = round2Report(items.reduce((acc, row) => acc + row.line_total, 0));
  const maxItems = opts.maxItems ?? SALES_DETAIL_MAX_ITEMS;
  const truncated = items.length > maxItems;

  return {
    period: { from: opts.fromYmd, to: opts.toYmd },
    competence: {
      sales: 'competence_date ou receivable.created_at (data comercial da venda)',
    },
    summary: {
      receivables_count: receivableIds.size,
      lines_count: items.length,
      quantity,
      total,
      truncated,
    },
    items: truncated ? items.slice(0, maxItems) : items,
    notes:
      'Cada linha é um item cobrado na data da venda. Cobranças canceladas ficam de fora. Devoluções comerciais não abatem esta lista — use Movimentação por setor ou Vendas por produto para o líquido.',
  };
}

type HeaderExtraRow = {
  id: string;
  guardian_id: string | null;
};

type LineExtraRow = {
  id: string;
  pet_id: string | null;
};

export async function loadSalesDetailReport(opts: {
  clinicId: string;
  unitId: string;
  fromYmd: string;
  toYmd: string;
}): Promise<{ ok: true; report: SalesDetailReport } | { ok: false; error: string }> {
  const bundle = await loadCommercialPeriodBundle({
    clinicId: opts.clinicId,
    unitFilter: { mode: 'unit', unitId: opts.unitId },
    fromYmd: opts.fromYmd,
    toYmd: opts.toYmd,
  });
  if (!bundle.ok) return bundle;

  const recIds = bundle.salesHeaders.map((h) => h.id);
  const guardianByReceivable = new Map<string, string | null>();
  for (let i = 0; i < recIds.length; i += 200) {
    const chunk = recIds.slice(i, i + 200);
    if (!chunk.length) continue;
    const extra = await fetchAllSupabaseRows<HeaderExtraRow>({
      table: 'hub_receivables',
      select: 'id, guardian_id',
      apply: (q) => q.eq('clinic_id', opts.clinicId).in('id', chunk),
      orderColumns: [{ column: 'id', ascending: true }],
    });
    if (extra.error) return { ok: false, error: extra.error };
    for (const row of extra.rows) guardianByReceivable.set(row.id, row.guardian_id);
  }

  const guardianIds = [
    ...new Set([...guardianByReceivable.values()].filter((id): id is string => Boolean(id))),
  ];
  const guardianName = new Map<string, string>();
  for (let i = 0; i < guardianIds.length; i += 200) {
    const chunk = guardianIds.slice(i, i + 200);
    if (!chunk.length) continue;
    const g = await fetchAllSupabaseRows<{ id: string; full_name: string | null }>({
      table: 'hub_guardians',
      select: 'id, full_name',
      apply: (q) => q.eq('clinic_id', opts.clinicId).in('id', chunk),
      orderColumns: [{ column: 'id', ascending: true }],
    });
    if (g.error) return { ok: false, error: g.error };
    for (const row of g.rows) guardianName.set(row.id, String(row.full_name ?? '').trim());
  }

  const lineIds = bundle.saleLines.map((l) => l.id);
  const petIdByLine = new Map<string, string | null>();
  for (let i = 0; i < lineIds.length; i += 200) {
    const chunk = lineIds.slice(i, i + 200);
    if (!chunk.length) continue;
    const extra = await fetchAllSupabaseRows<LineExtraRow>({
      table: 'hub_receivable_lines',
      select: 'id, pet_id',
      apply: (q) => q.eq('clinic_id', opts.clinicId).in('id', chunk),
      orderColumns: [{ column: 'id', ascending: true }],
    });
    if (extra.error) return { ok: false, error: extra.error };
    for (const row of extra.rows) petIdByLine.set(row.id, row.pet_id);
  }

  const petIds = [...new Set([...petIdByLine.values()].filter((id): id is string => Boolean(id)))];
  const petName = new Map<string, string>();
  for (let i = 0; i < petIds.length; i += 200) {
    const chunk = petIds.slice(i, i + 200);
    if (!chunk.length) continue;
    const pets = await fetchAllSupabaseRows<{ id: string; name: string | null }>({
      table: 'hub_pets',
      select: 'id, name',
      apply: (q) => q.eq('clinic_id', opts.clinicId).in('id', chunk),
      orderColumns: [{ column: 'id', ascending: true }],
    });
    if (pets.error) return { ok: false, error: pets.error };
    for (const row of pets.rows) petName.set(row.id, String(row.name ?? '').trim());
  }

  const headers: SalesDetailHeader[] = bundle.salesHeaders.map((h: ReceivableHeaderRow) => {
    const guardianId = guardianByReceivable.get(h.id) ?? null;
    return {
      id: h.id,
      created_at: h.created_at,
      competence_date: h.competence_date,
      status: h.status,
      guardian_id: guardianId,
      guardian_name: guardianId ? guardianName.get(guardianId) || null : null,
    };
  });

  const lines: SalesDetailLine[] = bundle.saleLines.map((l: SaleLineRow) => {
    const petId = petIdByLine.get(l.id) ?? null;
    return {
      id: l.id,
      receivable_id: l.receivable_id,
      line_kind: l.line_kind,
      description: l.description,
      quantity: l.quantity,
      line_total: l.line_total,
      pet_id: petId,
      pet_name: petId ? petName.get(petId) || null : null,
    };
  });

  return {
    ok: true,
    report: buildSalesDetailReport({
      fromYmd: opts.fromYmd,
      toYmd: opts.toYmd,
      headers,
      lines,
    }),
  };
}
