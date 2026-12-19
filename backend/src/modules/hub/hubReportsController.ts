import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import { resolveStaffIdForUser } from './hubStaffResolve';
import { resolveReportUnitScope } from './hubReportUnitScope';
import { mergeExplicitAndImpliedAppointmentIds } from './hubNoShowUtils';
import type { HubReportUnitMode } from './reportsContract';

const uuidStr = z.string().uuid();

async function resolveUnitFromReportQuery(
  req: Request,
  clinicId: string,
  unitMode: HubReportUnitMode,
): Promise<{ ok: true; unit_id: string | null } | { ok: false; status: number; error: string }> {
  const userId = req.user?.id;
  if (!userId) return { ok: false, status: 401, error: 'Usuário não autenticado' };
  const unitRaw = typeof req.query.unit_id === 'string' ? req.query.unit_id.trim() : '';
  if (unitRaw) {
    const unitParsed = uuidStr.safeParse(unitRaw);
    if (!unitParsed.success) return { ok: false, status: 400, error: 'unit_id inválido' };
  }
  const scope = await resolveReportUnitScope({
    userId,
    clinicId,
    requestedUnitId: unitRaw || null,
    unitMode,
  });
  if (!scope.ok) return { ok: false, status: scope.status, error: scope.error };
  return { ok: true, unit_id: scope.unitId };
}

function ymdTodayUtc(): string {
  const dt = new Date();
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function daysBetweenYmd(fromYmd: string, toYmd: string): number {
  const a = Date.parse(`${fromYmd}T12:00:00Z`);
  const b = Date.parse(`${toYmd}T12:00:00Z`);
  return Math.floor((b - a) / 86_400_000);
}

/**
 * Clientes ativos sem visita (agendamento não cancelado ou recebível) há N dias.
 * Query: clinic_id, days (default 60), unit_id opcional (filtra última atividade na unidade).
 */
export const getHubAbsentClientsReport = async (req: Request, res: Response) => {
  try {
    const clinic = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = clinic.data;
    const unitRes = await resolveUnitFromReportQuery(req, clinic_id, 'clinic_aggregate_if_allowed');
    if (!unitRes.ok) return res.status(unitRes.status).json({ error: unitRes.error });
    const unit_id = unitRes.unit_id;

    const daysParsed = z.coerce.number().int().min(7).max(730).safeParse(req.query.days);
    const days = daysParsed.success ? daysParsed.data : 60;
    const asOf = ymdTodayUtc();
    const cutoffYmd = addDaysYmd(asOf, -days);
    const cutoffIso = `${cutoffYmd}T00:00:00.000Z`;

    const { data: guardians, error: gErr } = await supabaseAdmin
      .from('hub_guardians')
      .select('id, full_name, phone, email, client_status, created_at')
      .eq('clinic_id', clinic_id)
      .eq('client_status', 'active')
      .is('deleted_at', null)
      .order('full_name', { ascending: true })
      .limit(3000);
    if (gErr) return res.status(500).json({ error: gErr.message });

    const lastActivity = new Map<string, { at: string; source: 'appointment' | 'receivable' }>();

    let apptQ = supabaseAdmin
      .from('hub_appointments')
      .select('guardian_id, starts_at, unit_id')
      .eq('clinic_id', clinic_id)
      .not('guardian_id', 'is', null)
      .neq('status', 'cancelled')
      .order('starts_at', { ascending: false })
      .limit(8000);
    if (unit_id) apptQ = apptQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: appts, error: aErr } = await apptQ;
    if (aErr) return res.status(500).json({ error: aErr.message });
    for (const row of appts ?? []) {
      const gid = row.guardian_id as string;
      if (!gid || lastActivity.has(gid)) continue;
      lastActivity.set(gid, { at: row.starts_at as string, source: 'appointment' });
    }

    let recQ = supabaseAdmin
      .from('hub_receivables')
      .select('guardian_id, created_at, competence_date, unit_id')
      .eq('clinic_id', clinic_id)
      .not('guardian_id', 'is', null)
      .is('deleted_at', null)
      .neq('status', 'cancelled')
      .order('created_at', { ascending: false })
      .limit(8000);
    if (unit_id) recQ = recQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: recs, error: rErr } = await recQ;
    if (rErr) return res.status(500).json({ error: rErr.message });
    for (const row of recs ?? []) {
      const gid = row.guardian_id as string;
      if (!gid) continue;
      const competence = String((row as { competence_date?: string | null }).competence_date ?? '').slice(0, 10);
      const at = /^\d{4}-\d{2}-\d{2}$/.test(competence)
        ? `${competence}T12:00:00.000-03:00`
        : (row.created_at as string);
      const prev = lastActivity.get(gid);
      if (!prev || at > prev.at) {
        lastActivity.set(gid, { at, source: 'receivable' });
      }
    }

    const items: Array<{
      guardian_id: string;
      full_name: string;
      phone: string | null;
      email: string | null;
      last_activity_at: string | null;
      last_activity_source: 'appointment' | 'receivable' | null;
      days_absent: number | null;
      never_attended: boolean;
    }> = [];

    for (const g of guardians ?? []) {
      const act = lastActivity.get(g.id as string);
      if (act && act.at >= cutoffIso) continue;
      const lastYmd = act ? act.at.slice(0, 10) : null;
      items.push({
        guardian_id: g.id as string,
        full_name: String(g.full_name ?? ''),
        phone: (g.phone as string | null) ?? null,
        email: (g.email as string | null) ?? null,
        last_activity_at: act?.at ?? null,
        last_activity_source: act?.source ?? null,
        days_absent: lastYmd ? daysBetweenYmd(lastYmd, asOf) : null,
        never_attended: !act,
      });
    }

    items.sort((a, b) => {
      if (a.never_attended !== b.never_attended) return a.never_attended ? 1 : -1;
      const da = a.days_absent ?? 0;
      const db = b.days_absent ?? 0;
      if (da !== db) return db - da;
      return a.full_name.localeCompare(b.full_name, 'pt-BR');
    });

    return res.json({
      as_of: asOf,
      days,
      cutoff: cutoffYmd,
      unit_id,
      summary: {
        absent_count: items.length,
        never_attended_count: items.filter((i) => i.never_attended).length,
        active_guardians_scanned: guardians?.length ?? 0,
      },
      items: items.slice(0, 500),
    });
  } catch (e: unknown) {
    console.error('getHubAbsentClientsReport', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

function parseReportPeriod(q: {
  days?: unknown;
  from?: unknown;
  to?: unknown;
}): { ok: true; fromYmd: string; toYmd: string } | { ok: false; error: string } {
  const fromRaw = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(q.from);
  const toRaw = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(q.to);
  if (fromRaw.success && toRaw.success) {
    if (fromRaw.data > toRaw.data) return { ok: false, error: 'from não pode ser maior que to' };
    return { ok: true, fromYmd: fromRaw.data, toYmd: toRaw.data };
  }
  const days = z.coerce.number().int().min(1).max(366).safeParse(q.days);
  const n = days.success ? days.data : 30;
  const toYmd = ymdTodayUtc();
  const fromYmd = addDaysYmd(toYmd, -(n - 1));
  return { ok: true, fromYmd, toYmd };
}

/**
 * No-shows: reservas de hotel/creche com status no_show + agendamentos
 * confirmados/pendentes cujo horário já passou sem evolução (falta implícita).
 */
export const getHubNoShowsReport = async (req: Request, res: Response) => {
  try {
    const clinic = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = clinic.data;
    const unitRes = await resolveUnitFromReportQuery(req, clinic_id, 'clinic_aggregate_if_allowed');
    if (!unitRes.ok) return res.status(unitRes.status).json({ error: unitRes.error });
    const unit_id = unitRes.unit_id;

    const period = parseReportPeriod(req.query);
    if (!period.ok) return res.status(400).json({ error: period.error });
    const { fromYmd, toYmd } = period;
    const fromIso = `${fromYmd}T00:00:00.000Z`;
    const toIso = `${toYmd}T23:59:59.999Z`;
    const nowIso = new Date().toISOString();

    let boardQ = supabaseAdmin
      .from('hub_boarding_reservations')
      .select(
        `id, mode, status, expected_check_in, expected_check_out, pet_id, guardian_id, unit_id,
        hub_pets!hub_boarding_reservations_pet_id_fkey(name),
        hub_guardians!hub_boarding_reservations_guardian_id_fkey(full_name, phone)`
      )
      .eq('clinic_id', clinic_id)
      .eq('status', 'no_show')
      .gte('expected_check_in', fromIso)
      .lte('expected_check_in', toIso)
      .order('expected_check_in', { ascending: false })
      .limit(500);
    if (unit_id) boardQ = boardQ.eq('unit_id', unit_id);
    const { data: boardingRows, error: bErr } = await boardQ;
    if (bErr) return res.status(500).json({ error: bErr.message });

    let explicitApptQ = supabaseAdmin
      .from('hub_appointments')
      .select('id, status, starts_at, ends_at, guardian_id, pet_id, unit_id, title, hub_staff_member_id')
      .eq('clinic_id', clinic_id)
      .eq('status', 'no_show')
      .gte('starts_at', fromIso)
      .lte('starts_at', toIso)
      .order('starts_at', { ascending: false })
      .limit(500);
    if (unit_id) explicitApptQ = explicitApptQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: explicitApptRows, error: eErr } = await explicitApptQ;
    if (eErr) return res.status(500).json({ error: eErr.message });

    let impliedApptQ = supabaseAdmin
      .from('hub_appointments')
      .select('id, status, starts_at, ends_at, guardian_id, pet_id, unit_id, title, hub_staff_member_id')
      .eq('clinic_id', clinic_id)
      .in('status', ['confirmed', 'pending_confirm'])
      .gte('starts_at', fromIso)
      .lte('starts_at', toIso)
      .lt('ends_at', nowIso)
      .order('starts_at', { ascending: false })
      .limit(500);
    if (unit_id) impliedApptQ = impliedApptQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: impliedApptRows, error: aErr } = await impliedApptQ;
    if (aErr) return res.status(500).json({ error: aErr.message });

    const mergedApptIds = mergeExplicitAndImpliedAppointmentIds(
      (explicitApptRows ?? []).map((r) => r.id as string),
      (impliedApptRows ?? []).map((r) => r.id as string),
    );
    const impliedOnlyIdSet = new Set(mergedApptIds.impliedOnly);
    const impliedOnly = (impliedApptRows ?? []).filter((r) => impliedOnlyIdSet.has(r.id as string));

    const guIds = [
      ...new Set(
        [
          ...(boardingRows ?? []).map((r) => r.guardian_id as string | null),
          ...(explicitApptRows ?? []).map((r) => r.guardian_id as string | null),
          ...impliedOnly.map((r) => r.guardian_id as string | null),
        ].filter(Boolean) as string[]
      ),
    ];
    const petIds = [
      ...new Set(
        [
          ...(boardingRows ?? []).map((r) => r.pet_id as string | null),
          ...(explicitApptRows ?? []).map((r) => r.pet_id as string | null),
          ...impliedOnly.map((r) => r.pet_id as string | null),
        ].filter(Boolean) as string[]
      ),
    ];
    const guardianMap = new Map<string, { full_name: string; phone: string | null }>();
    const petMap = new Map<string, string>();
    if (guIds.length > 0) {
      const { data: gus } = await supabaseAdmin
        .from('hub_guardians')
        .select('id, full_name, phone')
        .in('id', guIds);
      for (const g of gus ?? []) {
        guardianMap.set(g.id as string, {
          full_name: String(g.full_name ?? ''),
          phone: (g.phone as string | null) ?? null,
        });
      }
    }
    if (petIds.length > 0) {
      const { data: pets } = await supabaseAdmin.from('hub_pets').select('id, name').in('id', petIds);
      for (const p of pets ?? []) petMap.set(p.id as string, String(p.name ?? ''));
    }

    // Denominador para taxa: atendimentos "fechados" no período + no-shows
    let doneQ = supabaseAdmin
      .from('hub_appointments')
      .select('id', { count: 'exact', head: true })
      .eq('clinic_id', clinic_id)
      .in('status', ['done', 'paid', 'in_progress', 'checked_in'])
      .gte('starts_at', fromIso)
      .lte('starts_at', toIso);
    if (unit_id) doneQ = doneQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { count: attendedCount } = await doneQ;

    let boardDoneQ = supabaseAdmin
      .from('hub_boarding_reservations')
      .select('id', { count: 'exact', head: true })
      .eq('clinic_id', clinic_id)
      .in('status', ['checked_out', 'checked_in'])
      .gte('expected_check_in', fromIso)
      .lte('expected_check_in', toIso);
    if (unit_id) boardDoneQ = boardDoneQ.eq('unit_id', unit_id);
    const { count: boardingAttendedCount } = await boardDoneQ;

    type Item = {
      id: string;
      source: 'boarding' | 'appointment';
      kind_label: string;
      when_at: string;
      guardian_name: string | null;
      phone: string | null;
      pet_name: string | null;
      status: string;
    };

    const items: Item[] = [];
    for (const r of boardingRows ?? []) {
      const g = r.guardian_id ? guardianMap.get(r.guardian_id as string) : null;
      // Prefer embedded join when present
      const embG = r.hub_guardians as { full_name?: string; phone?: string | null } | { full_name?: string; phone?: string | null }[] | null;
      const embGObj = Array.isArray(embG) ? embG[0] ?? null : embG;
      const embP = r.hub_pets as { name?: string } | { name?: string }[] | null;
      const embPObj = Array.isArray(embP) ? embP[0] ?? null : embP;
      items.push({
        id: r.id as string,
        source: 'boarding',
        kind_label: r.mode === 'daycare' ? 'Creche' : 'Hotel',
        when_at: r.expected_check_in as string,
        guardian_name: embGObj?.full_name ?? g?.full_name ?? null,
        phone: embGObj?.phone ?? g?.phone ?? null,
        pet_name: embPObj?.name ?? (r.pet_id ? petMap.get(r.pet_id as string) ?? null : null),
        status: 'no_show',
      });
    }
    for (const r of explicitApptRows ?? []) {
      const g = r.guardian_id ? guardianMap.get(r.guardian_id as string) : null;
      items.push({
        id: r.id as string,
        source: 'appointment',
        kind_label: (r.title as string | null)?.trim() || 'Agendamento',
        when_at: r.starts_at as string,
        guardian_name: g?.full_name ?? null,
        phone: g?.phone ?? null,
        pet_name: r.pet_id ? petMap.get(r.pet_id as string) ?? null : null,
        status: 'no_show',
      });
    }
    for (const r of impliedOnly) {
      const g = r.guardian_id ? guardianMap.get(r.guardian_id as string) : null;
      items.push({
        id: r.id as string,
        source: 'appointment',
        kind_label: (r.title as string | null)?.trim() || 'Agendamento',
        when_at: r.starts_at as string,
        guardian_name: g?.full_name ?? null,
        phone: g?.phone ?? null,
        pet_name: r.pet_id ? petMap.get(r.pet_id as string) ?? null : null,
        status: String(r.status),
      });
    }
    items.sort((a, b) => b.when_at.localeCompare(a.when_at));

    const boardingNoShows = (boardingRows ?? []).length;
    const appointmentExplicitNoShows = (explicitApptRows ?? []).length;
    const appointmentImpliedNoShows = impliedOnly.length;
    const totalNoShows = boardingNoShows + appointmentExplicitNoShows + appointmentImpliedNoShows;
    const attended = (attendedCount ?? 0) + (boardingAttendedCount ?? 0);
    const denom = attended + totalNoShows;
    const rate_pct = denom > 0 ? Math.round((totalNoShows / denom) * 1000) / 10 : 0;

    return res.json({
      period: { from: fromYmd, to: toYmd },
      unit_id,
      summary: {
        total_no_shows: totalNoShows,
        boarding_no_shows: boardingNoShows,
        appointment_no_shows: appointmentExplicitNoShows,
        appointment_implied_no_shows: appointmentImpliedNoShows,
        attended_count: attended,
        rate_pct,
      },
      items: items.slice(0, 400),
    });
  } catch (e: unknown) {
    console.error('getHubNoShowsReport', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** Série diária de ocupação hotel/creche no período. */
export const getHubBoardingOccupancySeriesReport = async (req: Request, res: Response) => {
  try {
    const clinic = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = clinic.data;
    const unitRes = await resolveUnitFromReportQuery(req, clinic_id, 'clinic_aggregate_if_allowed');
    if (!unitRes.ok) return res.status(unitRes.status).json({ error: unitRes.error });
    const unit_id = unitRes.unit_id;

    const period = parseReportPeriod(req.query);
    if (!period.ok) return res.status(400).json({ error: period.error });
    const { fromYmd, toYmd } = period;

    const fromTs = new Date(`${fromYmd}T00:00:00-03:00`).toISOString();
    const toTs = new Date(`${toYmd}T23:59:59.999-03:00`).toISOString();

    let rQ = supabaseAdmin
      .from('hub_boarding_reservations')
      .select('id, mode, status, expected_check_in, expected_check_out')
      .eq('clinic_id', clinic_id)
      .not('status', 'in', '("cancelled","no_show")')
      .lt('expected_check_in', toTs)
      .gt('expected_check_out', fromTs)
      .limit(5000);
    if (unit_id) rQ = rQ.eq('unit_id', unit_id);
    const { data: reservations, error: rErr } = await rQ;
    if (rErr) return res.status(500).json({ error: rErr.message });

    let settingsQ = supabaseAdmin
      .from('hub_unit_boarding_settings')
      .select('hotel_slots, daycare_slots_per_shift')
      .eq('clinic_id', clinic_id);
    if (unit_id) settingsQ = settingsQ.eq('unit_id', unit_id);
    const { data: settingsRows } = await settingsQ;
    const settings = settingsRows?.[0] ?? null;
    const hotelMax = settings?.hotel_slots != null ? Number(settings.hotel_slots) : null;
    const daycareMax = settings?.daycare_slots_per_shift != null ? Number(settings.daycare_slots_per_shift) : null;

    const days: Array<{
      date: string;
      hotel_current: number;
      hotel_max: number | null;
      hotel_pct: number | null;
      daycare_current: number;
      daycare_max: number | null;
      daycare_pct: number | null;
    }> = [];

    let peakHotel = 0;
    let peakDaycare = 0;
    let sumHotelPct = 0;
    let hotelPctDays = 0;
    let sumDaycarePct = 0;
    let daycarePctDays = 0;

    for (let d = fromYmd; ; d = addDaysYmd(d, 1)) {
      const dayStart = new Date(`${d}T00:00:00-03:00`).getTime();
      const dayEnd = new Date(`${d}T23:59:59.999-03:00`).getTime();
      let hotel = 0;
      let daycare = 0;
      for (const r of reservations ?? []) {
        const cin = Date.parse(r.expected_check_in as string);
        const cout = Date.parse(r.expected_check_out as string);
        if (Number.isNaN(cin) || Number.isNaN(cout)) continue;
        if (cin < dayEnd && cout > dayStart) {
          if (r.mode === 'hotel') hotel += 1;
          else if (r.mode === 'daycare') daycare += 1;
        }
      }
      const hotel_pct = hotelMax && hotelMax > 0 ? Math.round((hotel / hotelMax) * 1000) / 10 : null;
      const daycare_pct = daycareMax && daycareMax > 0 ? Math.round((daycare / daycareMax) * 1000) / 10 : null;
      days.push({
        date: d,
        hotel_current: hotel,
        hotel_max: hotelMax,
        hotel_pct,
        daycare_current: daycare,
        daycare_max: daycareMax,
        daycare_pct,
      });
      if (hotel > peakHotel) peakHotel = hotel;
      if (daycare > peakDaycare) peakDaycare = daycare;
      if (hotel_pct != null) {
        sumHotelPct += hotel_pct;
        hotelPctDays += 1;
      }
      if (daycare_pct != null) {
        sumDaycarePct += daycare_pct;
        daycarePctDays += 1;
      }
      if (d === toYmd) break;
    }

    return res.json({
      period: { from: fromYmd, to: toYmd },
      unit_id,
      capacity: { hotel_max: hotelMax, daycare_max: daycareMax },
      summary: {
        peak_hotel: peakHotel,
        peak_daycare: peakDaycare,
        avg_hotel_pct: hotelPctDays ? Math.round((sumHotelPct / hotelPctDays) * 10) / 10 : null,
        avg_daycare_pct: daycarePctDays ? Math.round((sumDaycarePct / daycarePctDays) * 10) / 10 : null,
        days_count: days.length,
      },
      days,
    });
  } catch (e: unknown) {
    console.error('getHubBoardingOccupancySeriesReport', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/**
 * Cohortes de clientes no período:
 * - novos: tutores cadastrados no período
 * - recorrentes: tutores com recebível no período e já tinham recebível antes
 * - primeira_compra: tutores cuja primeira venda (recebível) caiu no período
 */
export const getHubClientCohortsReport = async (req: Request, res: Response) => {
  try {
    const clinic = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = clinic.data;
    const unitRes = await resolveUnitFromReportQuery(req, clinic_id, 'clinic_aggregate_if_allowed');
    if (!unitRes.ok) return res.status(unitRes.status).json({ error: unitRes.error });
    const unit_id = unitRes.unit_id;

    const period = parseReportPeriod(req.query);
    if (!period.ok) return res.status(400).json({ error: period.error });
    const { fromYmd, toYmd } = period;
    const fromIso = `${fromYmd}T00:00:00.000Z`;
    const toIso = `${toYmd}T23:59:59.999Z`;

    const { data: newGuardians, error: ngErr } = await supabaseAdmin
      .from('hub_guardians')
      .select('id, full_name, phone, email, created_at, client_status')
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .gte('created_at', fromIso)
      .lte('created_at', toIso)
      .order('created_at', { ascending: false })
      .limit(500);
    if (ngErr) return res.status(500).json({ error: ngErr.message });

    let recQ = supabaseAdmin
      .from('hub_receivables')
      .select('id, guardian_id, final_amount, created_at, competence_date, unit_id, status')
      .eq('clinic_id', clinic_id)
      .not('guardian_id', 'is', null)
      .is('deleted_at', null)
      .neq('status', 'cancelled')
      .order('created_at', { ascending: true })
      .limit(12000);
    if (unit_id) recQ = recQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: recs, error: rErr } = await recQ;
    if (rErr) return res.status(500).json({ error: rErr.message });

    const firstSaleAt = new Map<string, string>();
    const priorGuardians = new Set<string>();
    const periodTotals = new Map<string, { amount: number; count: number }>();

    for (const row of recs ?? []) {
      const gid = row.guardian_id as string;
      const competence = String((row as { competence_date?: string | null }).competence_date ?? '').slice(0, 10);
      const at = /^\d{4}-\d{2}-\d{2}$/.test(competence)
        ? `${competence}T12:00:00.000-03:00`
        : (row.created_at as string);
      const prevFirst = firstSaleAt.get(gid);
      if (!prevFirst || at < prevFirst) firstSaleAt.set(gid, at);
      if (at < fromIso) priorGuardians.add(gid);
      if (at >= fromIso && at <= toIso) {
        const cur = periodTotals.get(gid) ?? { amount: 0, count: 0 };
        cur.amount = Math.round((cur.amount + Number(row.final_amount ?? 0)) * 100) / 100;
        cur.count += 1;
        periodTotals.set(gid, cur);
      }
    }

    const periodGuardianIds = [...periodTotals.keys()];
    const nameById = new Map<string, { full_name: string; phone: string | null }>();
    if (periodGuardianIds.length > 0) {
      const { data: gRows, error: gErr } = await supabaseAdmin
        .from('hub_guardians')
        .select('id, full_name, phone')
        .in('id', periodGuardianIds.slice(0, 2000));
      if (gErr) return res.status(500).json({ error: gErr.message });
      for (const g of gRows ?? []) {
        nameById.set(g.id as string, {
          full_name: String(g.full_name ?? ''),
          phone: (g.phone as string | null) ?? null,
        });
      }
    }

    const recurring: Array<{
      guardian_id: string;
      full_name: string;
      phone: string | null;
      receivables_count: number;
      total: number;
    }> = [];
    const firstPurchase: typeof recurring = [];

    for (const gid of periodGuardianIds) {
      const tot = periodTotals.get(gid)!;
      const meta = nameById.get(gid);
      const row = {
        guardian_id: gid,
        full_name: meta?.full_name ?? '—',
        phone: meta?.phone ?? null,
        receivables_count: tot.count,
        total: tot.amount,
      };
      const firstAt = firstSaleAt.get(gid);
      if (priorGuardians.has(gid)) recurring.push(row);
      else if (firstAt && firstAt >= fromIso && firstAt <= toIso) firstPurchase.push(row);
    }

    recurring.sort((a, b) => b.total - a.total);
    firstPurchase.sort((a, b) => b.total - a.total);

    return res.json({
      period: { from: fromYmd, to: toYmd },
      unit_id,
      summary: {
        new_clients_count: newGuardians?.length ?? 0,
        recurring_count: recurring.length,
        first_purchase_count: firstPurchase.length,
      },
      new_clients: (newGuardians ?? []).map((g) => ({
        guardian_id: g.id as string,
        full_name: String(g.full_name ?? ''),
        phone: (g.phone as string | null) ?? null,
        email: (g.email as string | null) ?? null,
        created_at: g.created_at as string,
        client_status: (g.client_status as string | null) ?? null,
      })),
      recurring: recurring.slice(0, 200),
      first_purchase: firstPurchase.slice(0, 200),
    });
  } catch (e: unknown) {
    console.error('getHubClientCohortsReport', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

function nextBirthdayOnOrAfter(birthYmd: string, fromYmd: string): string | null {
  const bm = birthYmd.slice(5, 7);
  const bd = birthYmd.slice(8, 10);
  if (!/^\d{2}$/.test(bm) || !/^\d{2}$/.test(bd)) return null;
  const fromY = Number(fromYmd.slice(0, 4));
  const tryYmd = (y: number) => {
    let day = Number(bd);
    const month = Number(bm);
    if (month === 2 && day === 29) {
      const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
      if (!leap) day = 28;
    }
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    return `${y}-${mm}-${dd}`;
  };
  let cand = tryYmd(fromY);
  if (cand < fromYmd) cand = tryYmd(fromY + 1);
  return cand;
}

/**
 * Aniversariantes (pets e tutores) nos próximos N dias (default 30).
 * Query: clinic_id, days (1–90).
 */
export const getHubBirthdaysReport = async (req: Request, res: Response) => {
  try {
    const clinic = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = clinic.data;
    const unitRes = await resolveUnitFromReportQuery(req, clinic_id, 'none');
    if (!unitRes.ok) return res.status(unitRes.status).json({ error: unitRes.error });
    const daysParsed = z.coerce.number().int().min(1).max(90).safeParse(req.query.days);
    const days = daysParsed.success ? daysParsed.data : 30;
    const asOf = ymdTodayUtc();
    const until = addDaysYmd(asOf, days);

    const [{ data: guardians, error: gErr }, { data: pets, error: pErr }] = await Promise.all([
      supabaseAdmin
        .from('hub_guardians')
        .select('id, full_name, phone, email, birth_date')
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .not('birth_date', 'is', null)
        .limit(5000),
      supabaseAdmin
        .from('hub_pets')
        .select('id, name, species, birth_date, clinic_id')
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .not('birth_date', 'is', null)
        .limit(8000),
    ]);
    if (gErr) return res.status(500).json({ error: gErr.message });
    if (pErr) return res.status(500).json({ error: pErr.message });

    const petIds = (pets ?? []).map((p) => p.id as string);
    const petGuardian = new Map<string, { guardian_id: string; guardian_name: string }>();
    if (petIds.length > 0) {
      const chunk = 500;
      for (let i = 0; i < petIds.length; i += chunk) {
        const slice = petIds.slice(i, i + chunk);
        const { data: links, error: lErr } = await supabaseAdmin
          .from('hub_pet_guardians')
          .select('pet_id, guardian_id, role, hub_guardians(id, full_name)')
          .in('pet_id', slice);
        if (lErr) return res.status(500).json({ error: lErr.message });
        for (const link of links ?? []) {
          const petId = link.pet_id as string;
          if (petGuardian.has(petId) && link.role !== 'primary') continue;
          const g = link.hub_guardians as { id?: string; full_name?: string } | { id?: string; full_name?: string }[] | null;
          const gObj = Array.isArray(g) ? g[0] : g;
          if (!gObj?.id) continue;
          petGuardian.set(petId, {
            guardian_id: gObj.id,
            guardian_name: String(gObj.full_name ?? ''),
          });
        }
      }
    }

    type BirthdayItem = {
      kind: 'guardian' | 'pet';
      id: string;
      name: string;
      birth_date: string;
      next_birthday: string;
      days_until: number;
      phone: string | null;
      guardian_id: string | null;
      guardian_name: string | null;
      species: string | null;
    };

    const items: BirthdayItem[] = [];

    for (const g of guardians ?? []) {
      const bd = String(g.birth_date ?? '');
      const next = nextBirthdayOnOrAfter(bd, asOf);
      if (!next || next > until) continue;
      items.push({
        kind: 'guardian',
        id: g.id as string,
        name: String(g.full_name ?? ''),
        birth_date: bd,
        next_birthday: next,
        days_until: daysBetweenYmd(asOf, next),
        phone: (g.phone as string | null) ?? null,
        guardian_id: g.id as string,
        guardian_name: String(g.full_name ?? ''),
        species: null,
      });
    }

    for (const p of pets ?? []) {
      const bd = String(p.birth_date ?? '');
      const next = nextBirthdayOnOrAfter(bd, asOf);
      if (!next || next > until) continue;
      const link = petGuardian.get(p.id as string);
      items.push({
        kind: 'pet',
        id: p.id as string,
        name: String(p.name ?? ''),
        birth_date: bd,
        next_birthday: next,
        days_until: daysBetweenYmd(asOf, next),
        phone: null,
        guardian_id: link?.guardian_id ?? null,
        guardian_name: link?.guardian_name ?? null,
        species: (p.species as string | null) ?? null,
      });
    }

    items.sort((a, b) => {
      if (a.days_until !== b.days_until) return a.days_until - b.days_until;
      return a.name.localeCompare(b.name, 'pt-BR');
    });

    return res.json({
      as_of: asOf,
      days,
      until,
      summary: {
        total: items.length,
        guardians: items.filter((i) => i.kind === 'guardian').length,
        pets: items.filter((i) => i.kind === 'pet').length,
      },
      items: items.slice(0, 500),
    });
  } catch (e: unknown) {
    console.error('getHubBirthdaysReport', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/**
 * Produtividade Banho & Tosa: sessões fechadas por profissional/dia no período.
 */
export const getHubGroomingProductivityReport = async (req: Request, res: Response) => {
  try {
    const clinic = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = clinic.data;
    const unitRes = await resolveUnitFromReportQuery(req, clinic_id, 'clinic_aggregate_if_allowed');
    if (!unitRes.ok) return res.status(unitRes.status).json({ error: unitRes.error });
    const unit_id = unitRes.unit_id;

    const period = parseReportPeriod(req.query);
    if (!period.ok) return res.status(400).json({ error: period.error });
    const { fromYmd, toYmd } = period;
    const fromIso = `${fromYmd}T00:00:00.000Z`;
    const toIso = `${toYmd}T23:59:59.999Z`;

    let q = supabaseAdmin
      .from('hub_grooming_sessions')
      .select(
        'id, hub_staff_member_id, grooming_stage, started_at, closed_at, checked_in_at, unit_id, pet_id, guardian_id'
      )
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .not('closed_at', 'is', null)
      .gte('closed_at', fromIso)
      .lte('closed_at', toIso)
      .order('closed_at', { ascending: false })
      .limit(5000);
    if (unit_id) q = q.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: sessions, error } = await q;
    if (error) return res.status(500).json({ error: error.message });

    const staffIds = [
      ...new Set(
        (sessions ?? [])
          .map((s) => s.hub_staff_member_id as string | null)
          .filter((id): id is string => Boolean(id))
      ),
    ];
    const staffNames = new Map<string, string>();
    if (staffIds.length > 0) {
      const { data: staffRows } = await supabaseAdmin
        .from('hub_staff_members')
        .select('id, full_name')
        .in('id', staffIds);
      for (const s of staffRows ?? []) {
        staffNames.set(s.id as string, String(s.full_name ?? ''));
      }
    }

    type StaffAgg = {
      staff_id: string | null;
      staff_name: string;
      closed_count: number;
      total_duration_min: number;
      duration_samples: number;
    };
    const byStaff = new Map<string, StaffAgg>();
    const byDayStaff = new Map<string, { date: string; staff_id: string | null; staff_name: string; closed_count: number }>();

    let closedTotal = 0;
    let durationSum = 0;
    let durationSamples = 0;

    for (const s of sessions ?? []) {
      closedTotal += 1;
      const sid = (s.hub_staff_member_id as string | null) ?? null;
      const key = sid ?? '__none__';
      const name = sid ? staffNames.get(sid) ?? '—' : 'Sem profissional';
      const agg = byStaff.get(key) ?? {
        staff_id: sid,
        staff_name: name,
        closed_count: 0,
        total_duration_min: 0,
        duration_samples: 0,
      };
      agg.closed_count += 1;

      const closedAt = s.closed_at ? Date.parse(s.closed_at as string) : NaN;
      const startedAt = s.started_at
        ? Date.parse(s.started_at as string)
        : s.checked_in_at
          ? Date.parse(s.checked_in_at as string)
          : NaN;
      if (!Number.isNaN(closedAt) && !Number.isNaN(startedAt) && closedAt >= startedAt) {
        const mins = Math.round((closedAt - startedAt) / 60_000);
        agg.total_duration_min += mins;
        agg.duration_samples += 1;
        durationSum += mins;
        durationSamples += 1;
      }
      byStaff.set(key, agg);

      const day = String(s.closed_at).slice(0, 10);
      const dayKey = `${day}|${key}`;
      const dayAgg = byDayStaff.get(dayKey) ?? {
        date: day,
        staff_id: sid,
        staff_name: name,
        closed_count: 0,
      };
      dayAgg.closed_count += 1;
      byDayStaff.set(dayKey, dayAgg);
    }

    const by_staff = [...byStaff.values()]
      .map((a) => ({
        staff_id: a.staff_id,
        staff_name: a.staff_name,
        closed_count: a.closed_count,
        avg_duration_min:
          a.duration_samples > 0 ? Math.round(a.total_duration_min / a.duration_samples) : null,
      }))
      .sort((a, b) => b.closed_count - a.closed_count);

    const by_day = [...byDayStaff.values()].sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return b.closed_count - a.closed_count;
    });

    return res.json({
      period: { from: fromYmd, to: toYmd },
      unit_id,
      summary: {
        closed_sessions: closedTotal,
        staff_count: by_staff.filter((s) => s.staff_id).length,
        avg_duration_min: durationSamples > 0 ? Math.round(durationSum / durationSamples) : null,
      },
      by_staff,
      by_day: by_day.slice(0, 500),
    });
  } catch (e: unknown) {
    console.error('getHubGroomingProductivityReport', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/**
 * Vacinas com próxima dose vencida ou a vencer nos próximos N dias.
 */
export const getHubVaccinesDueReport = async (req: Request, res: Response) => {
  try {
    const clinic = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = clinic.data;
    const unitRes = await resolveUnitFromReportQuery(req, clinic_id, 'none');
    if (!unitRes.ok) return res.status(unitRes.status).json({ error: unitRes.error });
    const daysParsed = z.coerce.number().int().min(1).max(180).safeParse(req.query.days);
    const days = daysParsed.success ? daysParsed.data : 30;
    const asOf = ymdTodayUtc();
    const until = addDaysYmd(asOf, days);

    const { data: rows, error } = await supabaseAdmin
      .from('hub_vaccination_records')
      .select(
        'id, pet_id, vaccine_name, administered_at, next_dose_at, batch_number, source, hub_pets(id, name, species, deleted_at, deceased_at, death_invalidated_at)'
      )
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .not('next_dose_at', 'is', null)
      .lte('next_dose_at', until)
      .order('next_dose_at', { ascending: true })
      .limit(1000);
    if (error) return res.status(500).json({ error: error.message });

    const { hasValidPetDeath } = await import('./petDeathService');
    const activeRows = (rows ?? []).filter((r) => {
      const petEmb = r.hub_pets as
        | {
            deleted_at?: string | null;
            deceased_at?: string | null;
            death_invalidated_at?: string | null;
          }
        | {
            deleted_at?: string | null;
            deceased_at?: string | null;
            death_invalidated_at?: string | null;
          }[]
        | null;
      const pet = Array.isArray(petEmb) ? petEmb[0] : petEmb;
      if (!pet) return true;
      if (pet.deleted_at) return false;
      return !hasValidPetDeath(pet);
    });

    const petIds = [...new Set(activeRows.map((r) => r.pet_id as string))];
    const petGuardian = new Map<string, { guardian_id: string; guardian_name: string; phone: string | null }>();
    if (petIds.length > 0) {
      const { data: links, error: lErr } = await supabaseAdmin
        .from('hub_pet_guardians')
        .select('pet_id, role, hub_guardians(id, full_name, phone)')
        .in('pet_id', petIds.slice(0, 2000));
      if (lErr) return res.status(500).json({ error: lErr.message });
      for (const link of links ?? []) {
        const petId = link.pet_id as string;
        if (petGuardian.has(petId) && link.role !== 'primary') continue;
        const g = link.hub_guardians as
          | { id?: string; full_name?: string; phone?: string | null }
          | { id?: string; full_name?: string; phone?: string | null }[]
          | null;
        const gObj = Array.isArray(g) ? g[0] : g;
        if (!gObj?.id) continue;
        petGuardian.set(petId, {
          guardian_id: gObj.id,
          guardian_name: String(gObj.full_name ?? ''),
          phone: gObj.phone ?? null,
        });
      }
    }

    const items = activeRows.map((r) => {
      const petEmb = r.hub_pets as
        | { id?: string; name?: string; species?: string }
        | { id?: string; name?: string; species?: string }[]
        | null;
      const pet = Array.isArray(petEmb) ? petEmb[0] : petEmb;
      const next = String(r.next_dose_at);
      const overdue = next < asOf;
      const link = petGuardian.get(r.pet_id as string);
      return {
        id: r.id as string,
        pet_id: r.pet_id as string,
        pet_name: pet?.name ?? '—',
        species: pet?.species ?? null,
        vaccine_name: String(r.vaccine_name ?? ''),
        administered_at: r.administered_at as string,
        next_dose_at: next,
        days_until: daysBetweenYmd(asOf, next),
        overdue,
        source: (r.source as string | null) ?? null,
        batch_number: (r.batch_number as string | null) ?? null,
        guardian_id: link?.guardian_id ?? null,
        guardian_name: link?.guardian_name ?? null,
        phone: link?.phone ?? null,
      };
    });

    return res.json({
      as_of: asOf,
      days,
      until,
      summary: {
        total: items.length,
        overdue: items.filter((i) => i.overdue).length,
        upcoming: items.filter((i) => !i.overdue).length,
      },
      items: items.slice(0, 500),
    });
  } catch (e: unknown) {
    console.error('getHubVaccinesDueReport', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/**
 * Produtividade do profissional logado (agendamentos + encounters).
 * Sempre filtra pelo staff do usuário — ignora staff_id da query.
 */
export const getHubMyAttendancesReport = async (req: Request, res: Response) => {
  try {
    const clinic = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = clinic.data;
    const unitRes = await resolveUnitFromReportQuery(req, clinic_id, 'optional_single');
    if (!unitRes.ok) return res.status(unitRes.status).json({ error: unitRes.error });
    const unit_id = unitRes.unit_id;

    const period = parseReportPeriod(req.query);
    if (!period.ok) return res.status(400).json({ error: period.error });
    const { fromYmd, toYmd } = period;
    const fromIso = `${fromYmd}T00:00:00.000Z`;
    const toIso = `${toYmd}T23:59:59.999Z`;

    const myStaffId = await resolveStaffIdForUser(clinic_id, req.user?.id);
    if (!myStaffId) {
      return res.status(403).json({
        error: 'Seu usuário não está vinculado a um profissional da equipe nesta clínica.',
      });
    }

    let apptQ = supabaseAdmin
      .from('hub_appointments')
      .select(
        'id, status, starts_at, ends_at, title, hub_service_type_id, pet_id, guardian_id, unit_id'
      )
      .eq('clinic_id', clinic_id)
      .eq('hub_staff_member_id', myStaffId)
      .gte('starts_at', fromIso)
      .lte('starts_at', toIso)
      .not('status', 'eq', 'cancelled')
      .order('starts_at', { ascending: false })
      .limit(500);
    if (unit_id) apptQ = apptQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: appts, error: aErr } = await apptQ;
    if (aErr) return res.status(500).json({ error: aErr.message });

    let encQ = supabaseAdmin
      .from('hub_encounters')
      .select(
        'id, status, started_at, completed_at, hub_appointment_id, pet_id, guardian_id, unit_id, created_at'
      )
      .eq('clinic_id', clinic_id)
      .eq('hub_staff_member_id', myStaffId)
      .is('deleted_at', null)
      .gte('created_at', fromIso)
      .lte('created_at', toIso)
      .order('created_at', { ascending: false })
      .limit(500);
    if (unit_id) encQ = encQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: encs, error: eErr } = await encQ;
    if (eErr) return res.status(500).json({ error: eErr.message });

    const serviceIds = [
      ...new Set(
        (appts ?? [])
          .map((a) => a.hub_service_type_id as string | null)
          .filter(Boolean) as string[]
      ),
    ];
    const serviceNames = new Map<string, string>();
    if (serviceIds.length > 0) {
      const { data: svcs } = await supabaseAdmin
        .from('hub_service_types')
        .select('id, name')
        .in('id', serviceIds);
      for (const s of svcs ?? []) serviceNames.set(s.id as string, String(s.name ?? s.id));
    }

    const byStatus = new Map<string, number>();
    const byService = new Map<string, { service_id: string; name: string; count: number }>();
    for (const a of appts ?? []) {
      const st = String(a.status ?? 'unknown');
      byStatus.set(st, (byStatus.get(st) ?? 0) + 1);
      const sid = (a.hub_service_type_id as string | null) ?? null;
      if (sid) {
        const cur = byService.get(sid) ?? {
          service_id: sid,
          name: serviceNames.get(sid) ?? 'Serviço',
          count: 0,
        };
        cur.count += 1;
        byService.set(sid, cur);
      }
    }

    const encByStatus = new Map<string, number>();
    for (const e of encs ?? []) {
      const st = String(e.status ?? 'unknown');
      encByStatus.set(st, (encByStatus.get(st) ?? 0) + 1);
    }

    const petIds = [
      ...new Set(
        [
          ...(appts ?? []).map((a) => a.pet_id as string | null),
          ...(encs ?? []).map((e) => e.pet_id as string | null),
        ].filter(Boolean) as string[]
      ),
    ];
    const guIds = [
      ...new Set(
        [
          ...(appts ?? []).map((a) => a.guardian_id as string | null),
          ...(encs ?? []).map((e) => e.guardian_id as string | null),
        ].filter(Boolean) as string[]
      ),
    ];
    const petMap = new Map<string, string>();
    const guardianMap = new Map<string, string>();
    if (petIds.length > 0) {
      const { data: pets } = await supabaseAdmin.from('hub_pets').select('id, name').in('id', petIds);
      for (const p of pets ?? []) petMap.set(p.id as string, String(p.name ?? ''));
    }
    if (guIds.length > 0) {
      const { data: gus } = await supabaseAdmin
        .from('hub_guardians')
        .select('id, full_name')
        .in('id', guIds);
      for (const g of gus ?? []) guardianMap.set(g.id as string, String(g.full_name ?? ''));
    }

    const items = [
      ...(appts ?? []).map((a) => ({
        id: a.id as string,
        kind: 'appointment' as const,
        when_at: a.starts_at as string,
        status: String(a.status ?? ''),
        title: (a.title as string | null)?.trim() || 'Agendamento',
        service_name: a.hub_service_type_id
          ? serviceNames.get(a.hub_service_type_id as string) ?? null
          : null,
        pet_name: a.pet_id ? petMap.get(a.pet_id as string) ?? null : null,
        guardian_name: a.guardian_id ? guardianMap.get(a.guardian_id as string) ?? null : null,
      })),
      ...(encs ?? []).map((e) => ({
        id: e.id as string,
        kind: 'encounter' as const,
        when_at: (e.started_at as string | null) || (e.completed_at as string | null) || (e.created_at as string),
        status: String(e.status ?? ''),
        title: 'Atendimento clínico',
        service_name: null as string | null,
        pet_name: e.pet_id ? petMap.get(e.pet_id as string) ?? null : null,
        guardian_name: e.guardian_id ? guardianMap.get(e.guardian_id as string) ?? null : null,
      })),
    ]
      .sort((a, b) => b.when_at.localeCompare(a.when_at))
      .slice(0, 400);

    return res.json({
      period: { from: fromYmd, to: toYmd },
      unit_id,
      staff_id: myStaffId,
      summary: {
        appointments_count: (appts ?? []).length,
        encounters_count: (encs ?? []).length,
        total_count: (appts ?? []).length + (encs ?? []).length,
      },
      by_appointment_status: [...byStatus.entries()]
        .map(([status, count]) => ({ status, count }))
        .sort((a, b) => b.count - a.count),
      by_encounter_status: [...encByStatus.entries()]
        .map(([status, count]) => ({ status, count }))
        .sort((a, b) => b.count - a.count),
      by_service: [...byService.values()].sort((a, b) => b.count - a.count),
      items,
    });
  } catch (e: unknown) {
    console.error('getHubMyAttendancesReport', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/**
 * No-shows dos agendamentos do profissional logado (sem hotel/boarding).
 * Sempre filtra pelo staff do usuário — ignora staff_id da query.
 */
export const getHubMyNoShowsReport = async (req: Request, res: Response) => {
  try {
    const clinic = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = clinic.data;
    const unitRes = await resolveUnitFromReportQuery(req, clinic_id, 'optional_single');
    if (!unitRes.ok) return res.status(unitRes.status).json({ error: unitRes.error });
    const unit_id = unitRes.unit_id;

    const period = parseReportPeriod(req.query);
    if (!period.ok) return res.status(400).json({ error: period.error });
    const { fromYmd, toYmd } = period;
    const fromIso = `${fromYmd}T00:00:00.000Z`;
    const toIso = `${toYmd}T23:59:59.999Z`;
    const nowIso = new Date().toISOString();

    const myStaffId = await resolveStaffIdForUser(clinic_id, req.user?.id);
    if (!myStaffId) {
      return res.status(403).json({
        error: 'Seu usuário não está vinculado a um profissional da equipe nesta clínica.',
      });
    }

    let explicitQ = supabaseAdmin
      .from('hub_appointments')
      .select('id, status, starts_at, ends_at, guardian_id, pet_id, unit_id, title, hub_staff_member_id')
      .eq('clinic_id', clinic_id)
      .eq('hub_staff_member_id', myStaffId)
      .eq('status', 'no_show')
      .gte('starts_at', fromIso)
      .lte('starts_at', toIso)
      .order('starts_at', { ascending: false })
      .limit(500);
    if (unit_id) explicitQ = explicitQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: explicitRows, error: eErr } = await explicitQ;
    if (eErr) return res.status(500).json({ error: eErr.message });

    let impliedQ = supabaseAdmin
      .from('hub_appointments')
      .select('id, status, starts_at, ends_at, guardian_id, pet_id, unit_id, title, hub_staff_member_id')
      .eq('clinic_id', clinic_id)
      .eq('hub_staff_member_id', myStaffId)
      .in('status', ['confirmed', 'pending_confirm'])
      .gte('starts_at', fromIso)
      .lte('starts_at', toIso)
      .lt('ends_at', nowIso)
      .order('starts_at', { ascending: false })
      .limit(500);
    if (unit_id) impliedQ = impliedQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { data: impliedRows, error: aErr } = await impliedQ;
    if (aErr) return res.status(500).json({ error: aErr.message });

    const mergedMine = mergeExplicitAndImpliedAppointmentIds(
      (explicitRows ?? []).map((r) => r.id as string),
      (impliedRows ?? []).map((r) => r.id as string),
    );
    const impliedOnlyIdSet = new Set(mergedMine.impliedOnly);
    const impliedOnly = (impliedRows ?? []).filter((r) => impliedOnlyIdSet.has(r.id as string));
    const apptRows = [...(explicitRows ?? []), ...impliedOnly];

    let doneQ = supabaseAdmin
      .from('hub_appointments')
      .select('id', { count: 'exact', head: true })
      .eq('clinic_id', clinic_id)
      .eq('hub_staff_member_id', myStaffId)
      .in('status', ['done', 'paid', 'in_progress', 'checked_in'])
      .gte('starts_at', fromIso)
      .lte('starts_at', toIso);
    if (unit_id) doneQ = doneQ.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { count: attendedCount } = await doneQ;

    const guIds = [
      ...new Set(apptRows.map((r) => r.guardian_id as string | null).filter(Boolean) as string[]),
    ];
    const petIds = [
      ...new Set(apptRows.map((r) => r.pet_id as string | null).filter(Boolean) as string[]),
    ];
    const guardianMap = new Map<string, { full_name: string; phone: string | null }>();
    const petMap = new Map<string, string>();
    if (guIds.length > 0) {
      const { data: gus } = await supabaseAdmin
        .from('hub_guardians')
        .select('id, full_name, phone')
        .in('id', guIds);
      for (const g of gus ?? []) {
        guardianMap.set(g.id as string, {
          full_name: String(g.full_name ?? ''),
          phone: (g.phone as string | null) ?? null,
        });
      }
    }
    if (petIds.length > 0) {
      const { data: pets } = await supabaseAdmin.from('hub_pets').select('id, name').in('id', petIds);
      for (const p of pets ?? []) petMap.set(p.id as string, String(p.name ?? ''));
    }

    const items = apptRows
      .map((r) => {
        const g = r.guardian_id ? guardianMap.get(r.guardian_id as string) : null;
        return {
          id: r.id as string,
          source: 'appointment' as const,
          kind_label: (r.title as string | null)?.trim() || 'Agendamento',
          when_at: r.starts_at as string,
          guardian_name: g?.full_name ?? null,
          phone: g?.phone ?? null,
          pet_name: r.pet_id ? petMap.get(r.pet_id as string) ?? null : null,
          status: String(r.status),
        };
      })
      .sort((a, b) => b.when_at.localeCompare(a.when_at));

    const appointmentExplicit = (explicitRows ?? []).length;
    const appointmentImplied = impliedOnly.length;
    const totalNoShows = appointmentExplicit + appointmentImplied;
    const attended = attendedCount ?? 0;
    const denom = attended + totalNoShows;
    const rate_pct = denom > 0 ? Math.round((totalNoShows / denom) * 1000) / 10 : 0;

    return res.json({
      period: { from: fromYmd, to: toYmd },
      unit_id,
      staff_id: myStaffId,
      summary: {
        total_no_shows: totalNoShows,
        appointment_no_shows: appointmentExplicit,
        appointment_implied_no_shows: appointmentImplied,
        attended_count: attended,
        rate_pct,
      },
      items: items.slice(0, 400),
    });
  } catch (e: unknown) {
    console.error('getHubMyNoShowsReport', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};
