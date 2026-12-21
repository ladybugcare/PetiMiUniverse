import { COAT_TYPE_LABELS, type CoatTypeValue } from '../../utils/hubServiceTypesPricingMatrix';
import { serviceGroupLabel } from '../../utils/serviceTypeSlug';
import { sizeTierLabelPt } from '../orcamentos/hubQuoteViewUtils';
import {
  STATUS_META,
  computeDisplayServiceLabel,
  laneKeyForAppointment,
  type AgendaAppointment,
  type AgendaGroupMode,
  type AgendaView,
} from './agendaModel';

export type AgendaPrintLayout = 'list' | 'grouped' | 'grid';
export type AgendaPrintGroupBy = AgendaGroupMode;
export type AgendaPrintOrientation = 'portrait' | 'landscape';

export type AgendaPrintColumn =
  | 'check'
  | 'details'
  | 'behavior'
  | 'pickup'
  | 'notes'
  | 'unit';

export type AgendaPrintOptions = {
  layout: AgendaPrintLayout;
  groupBy: AgendaPrintGroupBy;
  orientation: AgendaPrintOrientation;
  columns: AgendaPrintColumn[];
  pagePerSection: boolean;
};

export const AGENDA_PRINT_COLUMN_OPTIONS: Array<{ value: AgendaPrintColumn; label: string }> = [
  { value: 'check', label: 'Coluna para marcar' },
  { value: 'details', label: 'Porte e pelagem' },
  { value: 'behavior', label: 'Comportamento' },
  { value: 'pickup', label: 'Leva e traz' },
  { value: 'notes', label: 'Observações' },
  { value: 'unit', label: 'Unidade' },
];

export const AGENDA_PRINT_GROUP_LABEL: Record<AgendaPrintGroupBy, string> = {
  professional: 'profissional',
  category: 'grupo de serviço',
  resource: 'recurso',
};

const OPTIONS_STORAGE_KEY = 'petmi-hub-agenda-print-options-v1';

export function defaultAgendaPrintOptions(groupMode: AgendaGroupMode): AgendaPrintOptions {
  return {
    layout: groupMode === 'professional' ? 'grouped' : 'list',
    groupBy: groupMode,
    orientation: 'portrait',
    columns: ['check'],
    pagePerSection: false,
  };
}

export function loadAgendaPrintOptions(groupMode: AgendaGroupMode): AgendaPrintOptions {
  const base = defaultAgendaPrintOptions(groupMode);
  try {
    const raw = localStorage.getItem(OPTIONS_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<AgendaPrintOptions>;
    const layouts: AgendaPrintLayout[] = ['list', 'grouped', 'grid'];
    const columns = AGENDA_PRINT_COLUMN_OPTIONS.map((c) => c.value);
    return {
      layout: parsed.layout && layouts.includes(parsed.layout) ? parsed.layout : base.layout,
      // O agrupamento acompanha a agenda atual, para o papel seguir a tela.
      groupBy: groupMode,
      orientation:
        parsed.orientation === 'landscape' || parsed.orientation === 'portrait'
          ? parsed.orientation
          : base.orientation,
      columns: Array.isArray(parsed.columns)
        ? parsed.columns.filter((c): c is AgendaPrintColumn => columns.includes(c))
        : base.columns,
      pagePerSection: Boolean(parsed.pagePerSection),
    };
  } catch {
    return base;
  }
}

export function saveAgendaPrintOptions(options: AgendaPrintOptions) {
  try {
    localStorage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(options));
  } catch {
    /* ignore */
  }
}

export function toPrintYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatPrintDayTitle(d: Date): string {
  const text = d.toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function sortAppointmentsByStart(list: AgendaAppointment[]): AgendaAppointment[] {
  return [...list].sort(
    (a, b) => a.start.getTime() - b.start.getTime() || a.petName.localeCompare(b.petName, 'pt-BR'),
  );
}

export type AgendaPrintDay = {
  ymd: string;
  date: Date;
  appointments: AgendaAppointment[];
};

/** Dias do período, inclusive os que não têm atendimento, para a grade e os bloqueios. */
export function buildPrintDays(
  view: AgendaView,
  cursorDate: Date,
  appointments: AgendaAppointment[],
  weekStart: Date,
): AgendaPrintDay[] {
  const days: Date[] = [];
  if (view === 'day') {
    days.push(new Date(cursorDate.getFullYear(), cursorDate.getMonth(), cursorDate.getDate()));
  } else if (view === 'week') {
    for (let i = 0; i < 7; i++) {
      days.push(
        new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i),
      );
    }
  } else {
    const count = new Date(cursorDate.getFullYear(), cursorDate.getMonth() + 1, 0).getDate();
    for (let i = 1; i <= count; i++) {
      days.push(new Date(cursorDate.getFullYear(), cursorDate.getMonth(), i));
    }
  }

  const byDay = new Map<string, AgendaAppointment[]>();
  for (const a of appointments) {
    const key = toPrintYmd(a.start);
    const arr = byDay.get(key) ?? [];
    arr.push(a);
    byDay.set(key, arr);
  }

  const result = days.map((date) => {
    const ymd = toPrintYmd(date);
    return { ymd, date, appointments: sortAppointmentsByStart(byDay.get(ymd) ?? []) };
  });

  // Atendimentos visíveis cujo início cai fora dos dias montados continuam na impressão.
  const known = new Set(result.map((d) => d.ymd));
  for (const [ymd, list] of byDay) {
    if (known.has(ymd)) continue;
    const [y, m, d] = ymd.split('-').map(Number);
    result.push({ ymd, date: new Date(y, m - 1, d), appointments: sortAppointmentsByStart(list) });
  }
  return result.sort((a, b) => a.ymd.localeCompare(b.ymd));
}

export type AgendaPrintGroup = {
  key: string;
  label: string;
  appointments: AgendaAppointment[];
};

export function printGroupKey(a: AgendaAppointment, groupBy: AgendaPrintGroupBy): string {
  return laneKeyForAppointment(a, groupBy);
}

export function printGroupLabel(
  a: AgendaAppointment,
  groupBy: AgendaPrintGroupBy,
  resourceNames: Map<string, string>,
): string {
  if (groupBy === 'professional') {
    if (!a.professionalId) return 'Não atribuído';
    const name = a.professionalName?.trim();
    return name && name !== '—' ? name : 'Profissional';
  }
  if (groupBy === 'category') return serviceGroupLabel(a.group);
  const key = laneKeyForAppointment(a, 'resource');
  if (key === '__none__') return 'Sem recurso';
  const catalog = resourceNames.get(key);
  if (catalog) return catalog;
  const label = (a.resourceLabel ?? '').trim();
  if (label && label !== '—') return label;
  return 'Recurso';
}

function isUnassignedKey(key: string): boolean {
  return key === '__na__' || key === '__none__';
}

export function groupAppointmentsForPrint(
  appointments: AgendaAppointment[],
  groupBy: AgendaPrintGroupBy,
  resourceNames: Map<string, string> = new Map(),
): AgendaPrintGroup[] {
  const map = new Map<string, AgendaPrintGroup>();
  for (const a of sortAppointmentsByStart(appointments)) {
    const key = printGroupKey(a, groupBy);
    const existing = map.get(key);
    if (existing) {
      existing.appointments.push(a);
      continue;
    }
    map.set(key, {
      key,
      label: printGroupLabel(a, groupBy, resourceNames),
      appointments: [a],
    });
  }
  return [...map.values()].sort((a, b) => {
    const ua = isUnassignedKey(a.key);
    const ub = isUnassignedKey(b.key);
    if (ua !== ub) return ua ? 1 : -1;
    return a.label.localeCompare(b.label, 'pt-BR');
  });
}

export function formatPrintTimeRange(a: AgendaAppointment): string {
  const start = a.start.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (!a.end || Number.isNaN(a.end.getTime())) return start;
  const end = a.end.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `${start}–${end}`;
}

export function printServiceLabel(a: AgendaAppointment): string {
  return a.displayServiceLabel?.trim() || computeDisplayServiceLabel(a) || a.serviceName || '—';
}

/** Serviço impresso com a indicação de leva e traz quando não há coluna própria. */
export function printServiceWithPickup(a: AgendaAppointment): string {
  const service = printServiceLabel(a);
  const pickup = printPickupLabel(a);
  if (!pickup) return service;
  if (service.toLocaleLowerCase('pt-BR').includes(pickup.toLocaleLowerCase('pt-BR'))) return service;
  if (pickup === 'Leva e Traz' && /leva\s*(?:e|&)\s*traz/i.test(service)) return service;
  return `${service} · Leva e traz: ${pickup}`;
}

export function printProfessionalResource(a: AgendaAppointment): string {
  const pro = a.professionalName && a.professionalName !== '—' ? a.professionalName : null;
  const resource = a.resourceLabel && a.resourceLabel !== '—' ? a.resourceLabel.trim() : null;
  return [pro, resource].filter(Boolean).join(' · ') || '—';
}

export function printStatusLabel(a: AgendaAppointment): string {
  return STATUS_META[a.status]?.label ?? a.status;
}

export function printPetDetails(a: AgendaAppointment): string {
  const parts: string[] = [];
  const breed = a.petBreed?.trim();
  if (breed) parts.push(breed);
  if (a.petSizeTier) parts.push(`Porte ${sizeTierLabelPt(a.petSizeTier).toLowerCase()}`);
  const coat = a.petCoatType?.trim();
  if (coat) parts.push(COAT_TYPE_LABELS[coat as CoatTypeValue] ?? coat);
  return parts.join(' · ');
}

export function printPickupLabel(a: AgendaAppointment): string {
  const parts: string[] = [];
  if (a.pickupPackage?.hasBefore) parts.push('Busca');
  if (a.pickupPackage?.hasAfter) parts.push('Entrega');
  if (parts.length === 0 && a.hasLevaTrazAddon) parts.push('Leva e Traz');
  if (parts.length === 0 && a.group === 'leva_traz' && a.appointment_kind !== 'pickup_route') {
    parts.push('Leva e Traz');
  }
  if (parts.length === 0 && a.appointment_kind === 'pickup_route') parts.push('Rota');
  return parts.length ? parts.join(' e ') : '';
}

export function printUnitLabel(a: AgendaAppointment): string {
  if (a.care_location_kind === 'partner_clinic') {
    return a.partnerClinic?.name ? `Parceiro: ${a.partnerClinic.name}` : 'Parceiro';
  }
  const name = a.unitName?.trim();
  return name && name !== '—' ? name : '';
}

export function printNotes(a: AgendaAppointment): string {
  return [a.notes, a.description]
    .map((v) => v?.trim())
    .filter((v): v is string => Boolean(v))
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .join(' · ');
}

export function printTitleForView(view: AgendaView): string {
  if (view === 'week') return 'Agenda da semana';
  if (view === 'month') return 'Agenda do mês';
  return 'Agenda do dia';
}

export function appointmentCountLabel(count: number): string {
  return `${count} atendimento${count === 1 ? '' : 's'}`;
}
