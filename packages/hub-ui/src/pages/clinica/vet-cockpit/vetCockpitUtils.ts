import type { DayBoardItem } from '../../../api/hubClinicalApi';
import type { HubEncounterOperationalPhase } from '../../../api/hubClinicalApi';
import type { HubAppointment } from '../../../api/hubAgendaApi';

const FINAL_STATUSES = new Set(['completed', 'done', 'cancelled']);

export function isFinalOperationalStatus(status: string): boolean {
  return FINAL_STATUSES.has(status);
}

export function itemOperationalStatus(item: DayBoardItem): string {
  // Cirurgia concluída sem alta: preferir "Finalizado" mesmo se o encounter ainda estiver aberto.
  if (item.surgery_status === 'completed') return 'completed';
  const base = (item.status as string) || item.appointment_status || 'waiting';
  const phase = (item as { operational_phase?: HubEncounterOperationalPhase | null }).operational_phase;
  if (base === 'in_progress' && phase === 'awaiting_exams') return 'awaiting_exams';
  if (base === 'in_progress' && phase === 'exams_returned') return 'exams_returned';
  return base;
}

/**
 * Cirurgia concluída aguardando destino (alta ambulatorial ou internação).
 * Se já houver internação ativa, o destino “internar” foi cumprido — não é limbo.
 */
export function isSurgeryPendingDestination(
  item: DayBoardItem,
  opts?: { hasActiveHospitalization?: boolean },
): boolean {
  if (opts?.hasActiveHospitalization) return false;
  return Boolean(item.surgery_id && item.surgery_status === 'completed' && !item.surgery_discharge_at);
}

export const VET_QUEUE_STATUS_LABEL: Record<string, string> = {
  waiting: 'Aguardando',
  checked_in: 'Tutor chegou',
  confirmed: 'Confirmado',
  pending_confirm: 'A confirmar',
  in_progress: 'Em atendimento',
  awaiting_exams: 'Em exames',
  exams_returned: 'Retornou dos exames',
  completed: 'Finalizado',
  done: 'Finalizado',
  cancelled: 'Cancelado',
};

export function formatQueueTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export function itemStartsAt(item: DayBoardItem): string | undefined {
  return (
    item.starts_at ||
    item.started_at ||
    (item.appointment as { starts_at?: string })?.starts_at
  );
}

export function isItemLate(item: DayBoardItem, now = Date.now()): boolean {
  const st = itemOperationalStatus(item);
  if (FINAL_STATUSES.has(st)) return false;
  const iso = itemStartsAt(item);
  if (!iso) return false;
  return new Date(iso).getTime() < now;
}

export function isItemEmergency(item: DayBoardItem): boolean {
  const kind =
    item.appointment_kind ??
    (item as { appointment?: { appointment_kind?: string } }).appointment?.appointment_kind;
  return kind === 'clinical_emergency';
}

export type TurnSummary = {
  remaining: number;
  current: DayBoardItem | null;
  next: DayBoardItem | null;
  late: number;
  total: number;
};

export function computeTurnSummary(items: DayBoardItem[], selected?: DayBoardItem | null): TurnSummary {
  const pending = items.filter((i) => !FINAL_STATUSES.has(itemOperationalStatus(i)));
  const inProgress = items.filter((i) => itemOperationalStatus(i) === 'in_progress');
  const current =
    selected && !FINAL_STATUSES.has(itemOperationalStatus(selected))
      ? selected
      : inProgress[0] ?? null;
  const currentIdx = current ? items.indexOf(current) : -1;
  let next: DayBoardItem | null = null;
  for (let i = currentIdx + 1; i < items.length; i += 1) {
    const st = itemOperationalStatus(items[i]!);
    if (!FINAL_STATUSES.has(st) && items[i] !== current) {
      next = items[i]!;
      break;
    }
  }
  if (!next) {
    next =
      pending.find((i) => i !== current && itemOperationalStatus(i) !== 'in_progress') ?? null;
  }
  const late = items.filter((i) => isItemLate(i)).length;
  return {
    remaining: pending.length,
    current,
    next,
    late,
    total: items.length,
  };
}

export function isDayBoardSurgery(item: DayBoardItem): boolean {
  if (item.surgery_id) return true;
  return item.service_type?.service_group === 'cirurgia';
}

export function isDayBoardHospitalization(item: DayBoardItem): boolean {
  return item.service_type?.service_group === 'internacao';
}

/** Ação primária do painel da fila (Operação do dia). */
export type DayBoardPrimaryAction =
  | { kind: 'open_surgery'; surgeryId: string }
  | { kind: 'start_surgery_from_appointment' }
  | { kind: 'admit_hospitalization' }
  | { kind: 'open_encounter'; encounterId: string }
  | { kind: 'start_consultation' }
  | { kind: 'none' };

export function resolveDayBoardPrimaryAction(item: DayBoardItem): DayBoardPrimaryAction {
  if (isDayBoardSurgery(item)) {
    if (item.surgery_id) return { kind: 'open_surgery', surgeryId: item.surgery_id };
    if (item.appointment_id) return { kind: 'start_surgery_from_appointment' };
    return { kind: 'none' };
  }
  if (isDayBoardHospitalization(item) && !item.encounter_id) {
    return { kind: 'admit_hospitalization' };
  }
  if (item.encounter_id) return { kind: 'open_encounter', encounterId: item.encounter_id };
  if (item.appointment_id) return { kind: 'start_consultation' };
  return { kind: 'none' };
}

export function dayBoardPrimaryActionLabel(action: DayBoardPrimaryAction): string {
  switch (action.kind) {
    case 'open_surgery':
    case 'start_surgery_from_appointment':
      return 'Abrir ficha da cirurgia';
    case 'admit_hospitalization':
      return 'Internar';
    case 'open_encounter':
      return 'Continuar atendimento';
    case 'start_consultation':
      return 'Iniciar consulta';
    default:
      return '';
  }
}

export function itemKey(item: DayBoardItem): string {
  return item.encounter_id || item.appointment_id || item.surgery_id || `${item.pet_id}-${itemStartsAt(item)}`;
}

export const VET_COCKPIT_SELECTION_KEY = 'hub-vet-cockpit-selected';

export function readStoredSelection(): string | null {
  try {
    return sessionStorage.getItem(VET_COCKPIT_SELECTION_KEY);
  } catch {
    return null;
  }
}

export function writeStoredSelection(key: string | null) {
  try {
    if (key) sessionStorage.setItem(VET_COCKPIT_SELECTION_KEY, key);
    else sessionStorage.removeItem(VET_COCKPIT_SELECTION_KEY);
  } catch {
    /* ignore */
  }
}

export function cockpitEncounterPath(encounterId: string, section?: string): string {
  const base = `/hub/clinica/atendimentos/${encounterId}`;
  if (!section) return base;
  return `${base}?section=${encodeURIComponent(section)}`;
}

export function petInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function sexLabel(sex?: string | null): string {
  if (sex === 'M') return 'Macho';
  if (sex === 'F') return 'Fêmea';
  return '—';
}

export function formatCockpitDayLabel(cursor: Date, total: number, now = new Date()): string {
  const sameDay =
    cursor.getFullYear() === now.getFullYear() &&
    cursor.getMonth() === now.getMonth() &&
    cursor.getDate() === now.getDate();
  const count = total === 1 ? '1 atendimento' : `${total} atendimentos`;
  if (sameDay) return `Hoje · ${count}`;
  const dateStr = cursor.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' });
  return `${dateStr} · ${count}`;
}

export function formatCockpitShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

export function caseStatusLabel(status?: string | null): string {
  if (status === 'monitoring') return 'Em acompanhamento';
  if (status === 'resolved') return 'Resolvido';
  if (status === 'cancelled') return 'Cancelado';
  return 'Em investigação';
}

/** Cursor local ao meio-dia para um YYYY-MM-DD (alinha com dayRangeIsoLocal). */
export function clinicCursorFromYmd(ymd: string | null | undefined): Date | null {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const year = Number(ymd.slice(0, 4));
  const month = Number(ymd.slice(5, 7));
  const day = Number(ymd.slice(8, 10));
  const cursor = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (cursor.getFullYear() !== year || cursor.getMonth() !== month - 1 || cursor.getDate() !== day) {
    return null;
  }
  return cursor;
}

export function dayBoardItemFromHubAppointment(appt: HubAppointment): DayBoardItem {
  const encounterId = appt.hub_encounter_id ?? undefined;
  return {
    kind: encounterId ? 'encounter' : 'appointment_slot',
    encounter_id: encounterId,
    appointment_id: appt.id,
    starts_at: appt.starts_at,
    ends_at: appt.ends_at,
    appointment_status: appt.status,
    appointment_kind: appt.appointment_kind ?? null,
    title: appt.title,
    notes: appt.notes,
    care_location_kind: appt.care_location_kind ?? undefined,
    hub_partner_clinic_id: appt.hub_partner_clinic_id ?? null,
    partner_clinic: appt.partner_clinic ?? null,
    pet_id: appt.pet_id,
    guardian_id: appt.guardian_id,
    hub_staff_member_id: appt.hub_staff_member_id,
    pet: appt.pet_id
      ? {
          id: appt.pet_id,
          name: appt.pet?.name || 'Pet',
          species: appt.pet?.species ?? undefined,
          breed: appt.pet?.breed ?? null,
        }
      : null,
    guardian: appt.guardian_id
      ? { id: appt.guardian_id, full_name: appt.guardian?.full_name || 'Tutor' }
      : null,
    staff_member: appt.hub_staff_member_id
      ? { id: appt.hub_staff_member_id, full_name: appt.staff_member?.full_name || 'Profissional' }
      : null,
    service_type: appt.hub_service_type_id
      ? {
          id: appt.hub_service_type_id,
          name: appt.service_type?.name || 'Serviço',
          service_group: appt.service_type?.service_group,
        }
      : null,
  };
}
