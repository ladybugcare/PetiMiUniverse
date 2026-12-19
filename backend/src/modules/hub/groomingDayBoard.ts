import { supabaseAdmin } from '../../config/supabase';
import { GROOMING_SESSION_SELECT } from './groomingSessionService';

const COMPLETED_STAGES = new Set(['ready', 'delivered', 'closed']);
const ID_CHUNK = 80;

export type GroomingDayBoardSessionRow = Record<string, unknown>;

export type GroomingDayBoardSessionScope = {
  clinicId: string;
  unitId?: string;
  staffMemberId?: string;
};

export function chunkIds(ids: string[], size = ID_CHUNK): string[][] {
  const unique = [...new Set(ids.filter(Boolean))];
  const out: string[][] = [];
  for (let i = 0; i < unique.length; i += size) out.push(unique.slice(i, i + size));
  return out;
}

/** Mesma regra que o board usava em memória: sessão do dia, check-in de hoje ou avulso criado hoje. */
export function sessionBelongsToGroomingDayBoard(
  session: {
    hub_appointment_id?: string | null;
    checked_in_at?: string | null;
    created_at?: string | null;
  },
  opts: { from: string; to: string; groomingApptIds: Iterable<string> },
): boolean {
  const apptIds = opts.groomingApptIds instanceof Set ? opts.groomingApptIds : new Set(opts.groomingApptIds);
  const appointmentId = session.hub_appointment_id ?? null;
  if (appointmentId && apptIds.has(appointmentId)) return true;
  const checkedIn = session.checked_in_at ?? null;
  if (checkedIn && checkedIn >= opts.from && checkedIn <= opts.to) return true;
  const created = session.created_at ?? '';
  return !appointmentId && created >= opts.from && created <= opts.to;
}

export function isCompletedGroomingVisit(row: {
  grooming_stage?: string | null;
  ready_at?: string | null;
  delivered_at?: string | null;
  closed_at?: string | null;
}): boolean {
  return (
    Boolean(row.closed_at) ||
    Boolean(row.delivered_at) ||
    Boolean(row.ready_at) ||
    COMPLETED_STAGES.has(String(row.grooming_stage || ''))
  );
}

/** Visita concluída anterior ao dia do board (não conta o próprio atendimento de hoje). */
export function countsAsPriorGroomingSession(
  row: {
    hub_appointment_id?: string | null;
    grooming_stage?: string | null;
    ready_at?: string | null;
    delivered_at?: string | null;
    closed_at?: string | null;
    checked_in_at?: string | null;
    created_at?: string | null;
  },
  opts: { from: string; to: string; todayApptIds: Set<string> },
): boolean {
  if (!isCompletedGroomingVisit(row)) return false;
  const appointmentId = row.hub_appointment_id ?? null;
  if (appointmentId && opts.todayApptIds.has(appointmentId)) return false;
  const checkedIn = row.checked_in_at ?? null;
  if (!appointmentId && checkedIn && checkedIn >= opts.from && checkedIn <= opts.to) return false;
  const created = row.created_at ?? null;
  if (!appointmentId && !checkedIn && created && created >= opts.from && created <= opts.to) return false;
  return true;
}

function applySessionScope<T extends { eq: Function; is: Function }>(
  query: T,
  scope: GroomingDayBoardSessionScope,
): T {
  let next: any = query.eq('clinic_id', scope.clinicId).is('deleted_at', null);
  if (scope.unitId) next = next.eq('unit_id', scope.unitId);
  if (scope.staffMemberId === '__na__') next = next.is('hub_staff_member_id', null);
  else if (scope.staffMemberId) next = next.eq('hub_staff_member_id', scope.staffMemberId);
  return next as T;
}

function mergeSessionRows(target: Map<string, GroomingDayBoardSessionRow>, rows: unknown[] | null | undefined) {
  for (const row of rows ?? []) {
    const rec = row as GroomingDayBoardSessionRow;
    const id = rec.id as string | undefined;
    if (id) target.set(id, rec);
  }
}

/**
 * Sessões do board do dia, recortadas no SQL.
 * Evita baixar o histórico inteiro da unidade (e o teto implícito do PostgREST).
 */
export async function fetchGroomingSessionsForDayBoard(opts: {
  scope: GroomingDayBoardSessionScope;
  from: string;
  to: string;
  groomingApptIds: string[];
}): Promise<{ rows: GroomingDayBoardSessionRow[]; error: { message: string } | null }> {
  const merged = new Map<string, GroomingDayBoardSessionRow>();

  const run = async (build: (q: any) => any) => {
    const query = applySessionScope(
      supabaseAdmin.from('hub_grooming_sessions').select(GROOMING_SESSION_SELECT),
      opts.scope,
    );
    return build(query);
  };

  const jobs: Array<Promise<{ data: unknown; error: { message: string } | null }>> = [];

  for (const part of chunkIds(opts.groomingApptIds)) {
    jobs.push(run((q) => q.in('hub_appointment_id', part)));
  }

  jobs.push(
    run((q) => q.gte('checked_in_at', opts.from).lte('checked_in_at', opts.to)),
  );
  jobs.push(
    run((q) =>
      q.is('hub_appointment_id', null).gte('created_at', opts.from).lte('created_at', opts.to),
    ),
  );

  const results = await Promise.all(jobs);
  for (const result of results) {
    if (result.error) return { rows: [], error: result.error };
    mergeSessionRows(merged, result.data as unknown[] | null);
  }

  return { rows: [...merged.values()], error: null };
}

const PRIOR_SESSION_SELECT =
  'pet_id, hub_appointment_id, grooming_stage, ready_at, delivered_at, closed_at, checked_in_at, created_at';

export async function fetchPriorGroomingSessionRows(
  clinicId: string,
  petIds: string[],
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const part of chunkIds(petIds)) {
    const completed = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select(PRIOR_SESSION_SELECT)
      .eq('clinic_id', clinicId)
      .in('pet_id', part)
      .is('deleted_at', null)
      .or(
        'grooming_stage.in.(ready,delivered,closed),ready_at.not.is.null,delivered_at.not.is.null,closed_at.not.is.null',
      );
    const result = completed.error
      ? await supabaseAdmin
          .from('hub_grooming_sessions')
          .select(PRIOR_SESSION_SELECT)
          .eq('clinic_id', clinicId)
          .in('pet_id', part)
          .is('deleted_at', null)
      : completed;
    if (result.error) return rows;
    rows.push(...((result.data ?? []) as Array<Record<string, unknown>>));
  }
  return rows;
}
