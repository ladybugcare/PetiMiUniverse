import type {
  HubClinicalExamStatus,
  HubEncounter,
  HubEncounterStatus,
  HubEncounterType,
  HubSpecialistReferralStatus,
} from '../../../api/hubClinicalApi';

/** Tipo de pedido dedicado a partir do prontuário (sempre com atendimento). */
export type ClinicRecordsSolicitacaoKind = 'exam' | 'referral';

/** @deprecated Preferir ClinicRecordsSolicitacaoKind + páginas dedicadas. */
export type ClinicRecordsSolicitacaoSection = 'sec-exames' | 'sec-encaminhamentos';

export type ClinicRecordsTabId =
  | 'casos'
  | 'timeline'
  | 'prescricoes'
  | 'vacinas'
  | 'cirurgias'
  | 'internacoes'
  | 'exames'
  | 'termos'
  | 'flags';

export const CLINIC_RECORDS_TABS: Array<{ id: ClinicRecordsTabId; label: string }> = [
  { id: 'casos', label: 'Casos' },
  { id: 'timeline', label: 'Linha do tempo' },
  { id: 'prescricoes', label: 'Prescrições' },
  { id: 'vacinas', label: 'Vacinas' },
  { id: 'cirurgias', label: 'Cirurgias' },
  { id: 'internacoes', label: 'Internações' },
  { id: 'exames', label: 'Exames' },
  { id: 'termos', label: 'Termos' },
  { id: 'flags', label: 'Alertas' },
];

const ENCOUNTER_STATUS_LABEL: Record<HubEncounterStatus, string> = {
  waiting: 'Aguardando',
  in_progress: 'Em atendimento',
  completed: 'Finalizado',
  cancelled: 'Cancelado',
};

const ENCOUNTER_TYPE_LABEL: Record<HubEncounterType, string> = {
  consultation: 'Consulta',
  return: 'Retorno',
  emergency: 'Emergência',
  procedure: 'Procedimento',
};

export function encounterStatusLabel(status: string): string {
  return ENCOUNTER_STATUS_LABEL[status as HubEncounterStatus] ?? status;
}

export function encounterTypeLabel(type: string): string {
  return ENCOUNTER_TYPE_LABEL[type as HubEncounterType] ?? type;
}

export function normalizeClinicRecordsSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

export function matchesClinicRecordsPetSearch(
  pet: {
    name: string;
    species?: string | null;
    primary_guardian?: { guardian_name?: string | null } | null;
  },
  rawQuery: string,
): boolean {
  const q = normalizeClinicRecordsSearch(rawQuery.trim());
  if (!q) return true;
  return [pet.name, pet.species, pet.primary_guardian?.guardian_name]
    .filter(Boolean)
    .some((part) => normalizeClinicRecordsSearch(String(part)).includes(q));
}

export function clinicRecordsTabBadge(count: number): number | null {
  return count > 0 ? count : null;
}

export function formatRecordDate(value?: string | null): string {
  if (!value) return '—';
  const iso = value.includes('T') ? value : `${value}T12:00:00`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString('pt-BR');
}

export function formatRecordDateTime(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return formatRecordDate(value);
  return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

export function vaccineSourceLabel(source?: string | null): string {
  return source === 'external' ? 'Externa' : 'Na clínica';
}

export function examLabKindLabel(kind?: string | null): string {
  return kind === 'external' ? 'Laboratório externo' : 'Laboratório interno';
}

export function examStatusTone(status: HubClinicalExamStatus | string): string {
  if (status === 'completed' || status === 'result_received') return 'completed';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'collected' || status === 'sent') return 'in_progress';
  return 'waiting';
}

export function referralStatusLabel(status: HubSpecialistReferralStatus | string): string {
  if (status === 'draft') return 'Rascunho';
  if (status === 'issued') return 'Emitido';
  if (status === 'cancelled') return 'Cancelado';
  return 'Ativo';
}

export function referralPriorityLabel(priority?: string | null): string {
  return priority === 'urgent' ? 'Urgente' : 'Rotina';
}

const OPEN_ENCOUNTER_STATUS_RANK: Record<string, number> = {
  in_progress: 0,
  waiting: 1,
};

function compareOpenEncounters(a: HubEncounter, b: HubEncounter): number {
  const byStatus =
    (OPEN_ENCOUNTER_STATUS_RANK[a.status] ?? 99) - (OPEN_ENCOUNTER_STATUS_RANK[b.status] ?? 99);
  if (byStatus !== 0) return byStatus;
  const ta = new Date(a.started_at || 0).getTime();
  const tb = new Date(b.started_at || 0).getTime();
  return tb - ta;
}

/** Atendimentos ainda editáveis (`in_progress` / `waiting`), ordenados. */
export function listOpenEncounters(encounters: HubEncounter[]): HubEncounter[] {
  return encounters
    .filter((e) => e.status === 'in_progress' || e.status === 'waiting')
    .sort(compareOpenEncounters);
}

/**
 * Atendimento ainda editável do pet (em andamento ou aguardando),
 * priorizando `in_progress` e o mais recente.
 */
export function findOpenEncounter(encounters: HubEncounter[]): HubEncounter | null {
  return listOpenEncounters(encounters)[0] ?? null;
}

export function solicitacaoExamOrderPath(petId: string, encounterId: string): string {
  const q = new URLSearchParams({ petId, encounterId });
  return `/hub/clinica/exames/nova?${q}`;
}

export function solicitacaoReferralPath(petId: string, encounterId: string): string {
  const q = new URLSearchParams({ petId, encounterId });
  return `/hub/clinica/encaminhamentos/nova?${q}`;
}

export function solicitacaoDedicatedPath(
  kind: ClinicRecordsSolicitacaoKind,
  petId: string,
  encounterId: string,
): string {
  return kind === 'exam'
    ? solicitacaoExamOrderPath(petId, encounterId)
    : solicitacaoReferralPath(petId, encounterId);
}
