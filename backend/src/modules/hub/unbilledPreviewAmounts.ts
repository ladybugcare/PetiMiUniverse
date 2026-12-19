/**
 * Valores da fila de não faturados em lote.
 * Evita um preview por origem (N+1) na lista usada pelo balcão e pelo relatório.
 */
import { supabaseAdmin } from '../../config/supabase';
import { isMissingPostgrestRelation } from '../../utils/supabaseSchemaErrors.js';
import { chunkIds } from './hubFinanceDayBoardOpen';
import { resolveAppliedSaleAmount } from './hubPricingResolve';
import { applyQuoteDiscount } from './hubQuoteDiscount';
import {
  buildHospitalizationChargeLine,
  buildHospitalizationDailyItems,
  round2 as roundHosp,
} from './hubHospitalizationBilling';

export type UnbilledPreviewAmountItem = {
  source_type: string;
  source_id: string;
  estimated_amount: number;
};

export type UnbilledPreviewAmountContext = {
  groomingAppointmentBySessionId: ReadonlyMap<string, string | null>;
  encounterAppointmentById: ReadonlyMap<string, string | null>;
};

type AppointmentServiceRow = {
  appointment_id?: string | null;
  sale_amount_applied?: number | null;
  hub_service_types?:
    | { sale_amount?: number | null }
    | { sale_amount?: number | null }[]
    | null;
};

type GroomingExtraRow = {
  hub_grooming_session_id?: string | null;
  sale_amount_snapshot?: number | null;
};

type QuoteAmountRow = {
  id: string;
  total_amount?: number | null;
  discount_kind?: 'percent' | 'fixed' | null;
  discount_value?: number | null;
};

type QuoteLineAmountRow = {
  quote_id?: string | null;
  line_total?: number | null;
};

export type HospitalizationAmountRow = {
  id: string;
  pet_id?: string | null;
  status?: string | null;
  admitted_at?: string | null;
  discharged_at?: string | null;
  daily_hub_service_type_id?: string | null;
  daily_unit_amount?: number | null;
  hub_encounter_id?: string | null;
  hub_appointment_id?: string | null;
};

export type HospitalizationChargeAmountRow = {
  id: string;
  hospitalization_id?: string | null;
  hub_service_type_id?: string | null;
  hub_inventory_item_id?: string | null;
  hub_inventory_lot_id?: string | null;
  service_name?: string | null;
  quantity?: number | null;
  unit_amount?: number | null;
  charge_kind?: string | null;
  service_date?: string | null;
};

const listInflight = new Map<string, Promise<unknown>>();

export function roundUnbilledAmount(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function unbilledListCacheKey(clinicId: string, unitId?: string): string {
  return `${clinicId}:${unitId ?? ''}`;
}

export async function coalesceUnbilledList<T>(key: string, factory: () => Promise<T>): Promise<T> {
  const existing = listInflight.get(key);
  if (existing) return existing as Promise<T>;
  const pending = factory().finally(() => {
    if (listInflight.get(key) === pending) listInflight.delete(key);
  });
  listInflight.set(key, pending);
  return pending;
}

export function resetUnbilledListInflightForTests(): void {
  listInflight.clear();
}

export function appointmentServicesSubtotal(rows: readonly AppointmentServiceRow[]): number {
  let subtotal = 0;
  for (const row of rows) {
    const st = row.hub_service_types;
    const stRow = Array.isArray(st) ? st[0] : st;
    subtotal += resolveAppliedSaleAmount(row.sale_amount_applied, stRow?.sale_amount);
  }
  return roundUnbilledAmount(subtotal);
}

export function groomingExtrasSubtotal(rows: readonly GroomingExtraRow[]): number {
  let subtotal = 0;
  for (const row of rows) subtotal += Number(row.sale_amount_snapshot ?? 0);
  return roundUnbilledAmount(subtotal);
}

export function quotePreviewFinalAmount(
  quote: QuoteAmountRow,
  lines: readonly QuoteLineAmountRow[],
): number {
  if (lines.length === 0) return roundUnbilledAmount(Number(quote.total_amount ?? 0));
  let subtotal = 0;
  for (const row of lines) subtotal += Number(row.line_total ?? 0);
  return applyQuoteDiscount(
    roundUnbilledAmount(subtotal),
    quote.discount_kind ?? null,
    quote.discount_value ?? null,
  );
}

export function hospitalizationsForEncounter(
  hosps: readonly HospitalizationAmountRow[],
  encounterId: string,
  appointmentId: string | null,
): HospitalizationAmountRow[] {
  const byId = new Map<string, HospitalizationAmountRow>();
  for (const hosp of hosps) {
    if (hosp.hub_encounter_id === encounterId) byId.set(hosp.id, hosp);
    else if (appointmentId && hosp.hub_appointment_id === appointmentId) byId.set(hosp.id, hosp);
  }
  return [...byId.values()];
}

export function hospitalizationsForAppointment(
  hosps: readonly HospitalizationAmountRow[],
  appointmentId: string,
): HospitalizationAmountRow[] {
  return hosps.filter((hosp) => hosp.hub_appointment_id === appointmentId);
}

export function hospitalizationOriginSubtotal(
  hosps: readonly HospitalizationAmountRow[],
  charges: readonly HospitalizationChargeAmountRow[],
  now: Date = new Date(),
): number {
  if (!hosps.length) return 0;
  const hospIds = new Set(hosps.map((h) => h.id));
  let subtotal = 0;
  for (const hosp of hosps) {
    const daily = buildHospitalizationDailyItems(
      {
        id: hosp.id,
        pet_id: hosp.pet_id ?? null,
        status: String(hosp.status ?? ''),
        admitted_at: String(hosp.admitted_at ?? ''),
        discharged_at: hosp.discharged_at ?? null,
        daily_hub_service_type_id: hosp.daily_hub_service_type_id ?? null,
        daily_unit_amount: hosp.daily_unit_amount == null ? null : Number(hosp.daily_unit_amount),
      },
      now,
    );
    if (daily) subtotal += daily.subtotal;
  }
  for (const charge of charges) {
    if (!charge.hospitalization_id || !hospIds.has(charge.hospitalization_id)) continue;
    subtotal += buildHospitalizationChargeLine(
      {
        id: charge.id,
        hub_service_type_id: charge.hub_service_type_id ?? null,
        hub_inventory_item_id: charge.hub_inventory_item_id ?? null,
        hub_inventory_lot_id: charge.hub_inventory_lot_id ?? null,
        service_name: charge.service_name ?? null,
        quantity: Number(charge.quantity ?? 1),
        unit_amount: Number(charge.unit_amount ?? 0),
        charge_kind: charge.charge_kind ?? null,
        service_date: charge.service_date ?? null,
      },
      hosps.find((h) => h.id === charge.hospitalization_id)?.pet_id ?? null,
    ).line_total;
  }
  return roundHosp(subtotal);
}

async function fetchInChunks<T>(
  ids: string[],
  query: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  if (!ids.length) return [];
  const rows: T[] = [];
  for (const chunk of chunkIds(ids)) {
    const { data, error } = await query(chunk);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
  }
  return rows;
}

async function fetchHospitalizationsForOrigins(
  clinicId: string,
  encounterIds: string[],
  appointmentIds: string[],
): Promise<HospitalizationAmountRow[]> {
  const byId = new Map<string, HospitalizationAmountRow>();
  const selectCols =
    'id, pet_id, status, admitted_at, discharged_at, daily_hub_service_type_id, daily_unit_amount, hub_encounter_id, hub_appointment_id';

  const load = async (column: 'hub_encounter_id' | 'hub_appointment_id', ids: string[]) => {
    if (!ids.length) return;
    for (const chunk of chunkIds(ids)) {
      const { data, error } = await supabaseAdmin
        .from('hub_hospitalizations')
        .select(selectCols)
        .eq('clinic_id', clinicId)
        .in(column, chunk)
        .is('deleted_at', null);
      if (error && !isMissingPostgrestRelation(error)) throw new Error(error.message);
      for (const row of data ?? []) {
        byId.set(row.id as string, row as HospitalizationAmountRow);
      }
    }
  };

  await Promise.all([load('hub_encounter_id', encounterIds), load('hub_appointment_id', appointmentIds)]);
  return [...byId.values()];
}

async function fetchHospitalizationCharges(
  hospIds: string[],
): Promise<HospitalizationChargeAmountRow[]> {
  if (!hospIds.length) return [];
  const rows: HospitalizationChargeAmountRow[] = [];
  for (const chunk of chunkIds(hospIds)) {
    const { data, error } = await supabaseAdmin
      .from('hub_hospitalization_charges')
      .select(
        'id, hospitalization_id, hub_service_type_id, hub_inventory_item_id, hub_inventory_lot_id, service_name, quantity, unit_amount, billing_mode, price_status, service_date, charge_kind',
      )
      .in('hospitalization_id', chunk)
      .eq('billing_mode', 'charge')
      .eq('price_status', 'confirmed')
      .is('deleted_at', null);
    if (error && !isMissingPostgrestRelation(error)) throw new Error(error.message);
    rows.push(...((data ?? []) as HospitalizationChargeAmountRow[]));
  }
  return rows;
}

/** Preenche estimated_amount das origens que antes chamavam preview um a um. */
export async function fillUnbilledPreviewAmounts(
  clinicId: string,
  items: UnbilledPreviewAmountItem[],
  ctx: UnbilledPreviewAmountContext,
  now: Date = new Date(),
): Promise<void> {
  const groomingIds = items.filter((i) => i.source_type === 'grooming_session').map((i) => i.source_id);
  const encounterIds = items.filter((i) => i.source_type === 'encounter').map((i) => i.source_id);
  const appointmentIds = items.filter((i) => i.source_type === 'appointment').map((i) => i.source_id);
  const quoteIds = items.filter((i) => i.source_type === 'quote').map((i) => i.source_id);

  const serviceAppointmentIds = [
    ...groomingIds.map((id) => ctx.groomingAppointmentBySessionId.get(id) ?? null),
    ...encounterIds.map((id) => ctx.encounterAppointmentById.get(id) ?? null),
    ...appointmentIds,
  ].filter((id): id is string => Boolean(id));

  const hospAppointmentIds = [
    ...encounterIds.map((id) => ctx.encounterAppointmentById.get(id) ?? null),
    ...appointmentIds,
  ].filter((id): id is string => Boolean(id));

  const [serviceRows, extraRows, quoteRows, quoteLineRows, hosps] = await Promise.all([
    fetchInChunks<AppointmentServiceRow>(serviceAppointmentIds, (chunk) =>
      supabaseAdmin
        .from('hub_appointment_services')
        .select('appointment_id, sale_amount_applied, hub_service_types(sale_amount)')
        .in('appointment_id', chunk),
    ),
    fetchInChunks<GroomingExtraRow>(groomingIds, (chunk) =>
      supabaseAdmin
        .from('hub_grooming_session_extras')
        .select('hub_grooming_session_id, sale_amount_snapshot')
        .eq('clinic_id', clinicId)
        .in('hub_grooming_session_id', chunk)
        .is('deleted_at', null),
    ),
    fetchInChunks<QuoteAmountRow>(quoteIds, (chunk) =>
      supabaseAdmin
        .from('hub_quotes')
        .select('id, total_amount, discount_kind, discount_value')
        .eq('clinic_id', clinicId)
        .in('id', chunk),
    ),
    fetchInChunks<QuoteLineAmountRow>(quoteIds, (chunk) =>
      supabaseAdmin
        .from('hub_quote_lines')
        .select('quote_id, line_total')
        .in('quote_id', chunk),
    ),
    fetchHospitalizationsForOrigins(clinicId, encounterIds, hospAppointmentIds),
  ]);

  const charges = await fetchHospitalizationCharges(hosps.map((h) => h.id));

  const servicesByAppointment = new Map<string, AppointmentServiceRow[]>();
  for (const row of serviceRows) {
    const apptId = row.appointment_id;
    if (!apptId) continue;
    const list = servicesByAppointment.get(apptId) ?? [];
    list.push(row);
    servicesByAppointment.set(apptId, list);
  }

  const extrasBySession = new Map<string, GroomingExtraRow[]>();
  for (const row of extraRows) {
    const sessionId = row.hub_grooming_session_id;
    if (!sessionId) continue;
    const list = extrasBySession.get(sessionId) ?? [];
    list.push(row);
    extrasBySession.set(sessionId, list);
  }

  const quoteById = new Map(quoteRows.map((row) => [row.id, row]));
  const linesByQuote = new Map<string, QuoteLineAmountRow[]>();
  for (const row of quoteLineRows) {
    const quoteId = row.quote_id;
    if (!quoteId) continue;
    const list = linesByQuote.get(quoteId) ?? [];
    list.push(row);
    linesByQuote.set(quoteId, list);
  }

  for (const item of items) {
    if (item.source_type === 'grooming_session') {
      if (!ctx.groomingAppointmentBySessionId.has(item.source_id)) throw new Error('NOT_FOUND');
      const apptId = ctx.groomingAppointmentBySessionId.get(item.source_id) ?? null;
      const services = apptId ? appointmentServicesSubtotal(servicesByAppointment.get(apptId) ?? []) : 0;
      item.estimated_amount = roundUnbilledAmount(
        services + groomingExtrasSubtotal(extrasBySession.get(item.source_id) ?? []),
      );
      continue;
    }
    if (item.source_type === 'encounter') {
      if (!ctx.encounterAppointmentById.has(item.source_id)) throw new Error('NOT_FOUND');
      const apptId = ctx.encounterAppointmentById.get(item.source_id) ?? null;
      const services = apptId ? appointmentServicesSubtotal(servicesByAppointment.get(apptId) ?? []) : 0;
      const hosp = hospitalizationOriginSubtotal(
        hospitalizationsForEncounter(hosps, item.source_id, apptId),
        charges,
        now,
      );
      item.estimated_amount = roundUnbilledAmount(services + hosp);
      continue;
    }
    if (item.source_type === 'appointment') {
      const services = appointmentServicesSubtotal(servicesByAppointment.get(item.source_id) ?? []);
      const hosp = hospitalizationOriginSubtotal(
        hospitalizationsForAppointment(hosps, item.source_id),
        charges,
        now,
      );
      item.estimated_amount = roundUnbilledAmount(services + hosp);
      continue;
    }
    if (item.source_type === 'quote') {
      const quote = quoteById.get(item.source_id);
      if (!quote) throw new Error('NOT_FOUND');
      item.estimated_amount = quotePreviewFinalAmount(quote, linesByQuote.get(item.source_id) ?? []);
    }
  }
}
