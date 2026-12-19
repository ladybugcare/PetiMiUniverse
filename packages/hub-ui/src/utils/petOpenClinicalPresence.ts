import { ymdSaoPauloFromIso } from './ymdSaoPaulo';

export const PET_OPEN_CLINICAL_CODE = 'PET_OPEN_CLINICAL_PRESENCE';

export const PET_OPEN_CLINICAL_CONFIRM_TITLE = 'Pet já em atendimento';

export const PET_OPEN_CLINICAL_CONFIRM_MESSAGE =
  'Este pet já possui um atendimento ou encaixe clínico em aberto. Continue o atual ou encerre-o antes de registrar outro.';

export type OpenClinicalPresenceKind = 'encounter' | 'appointment';

export type OpenClinicalPresenceConflict = {
  open_kind: OpenClinicalPresenceKind;
  open_id: string;
  open_status: string;
  hub_appointment_id: string | null;
  title: string | null;
  started_at: string | null;
  linked_hospitalization_id: string | null;
  linked_surgery_id: string | null;
  can_complete: boolean;
  can_cancel: boolean;
  cancel_block_reason: string | null;
  complete_block_reason: string | null;
  error?: string;
};

type ApiErrorLike = {
  message?: string;
  code?: string;
  body?: Record<string, unknown> | { code?: string; error?: string };
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export function isPetOpenClinicalPresenceError(err: unknown): boolean {
  const e = err as ApiErrorLike | null | undefined;
  if (!e) return false;
  const body = asRecord(e.body);
  if (e.code === PET_OPEN_CLINICAL_CODE || body?.code === PET_OPEN_CLINICAL_CODE) return true;
  const msg = (typeof body?.error === 'string' ? body.error : '') || e.message || '';
  return /atendimento ou encaixe clínico em aberto/i.test(msg);
}

export function petOpenClinicalPresenceMessage(err: unknown): string {
  const e = err as ApiErrorLike | null | undefined;
  const body = asRecord(e?.body);
  return (typeof body?.error === 'string' ? body.error : '') || e?.message || PET_OPEN_CLINICAL_CONFIRM_MESSAGE;
}

export function parseOpenClinicalPresenceConflict(source: unknown): OpenClinicalPresenceConflict | null {
  const root = asRecord(source);
  if (!root) return null;
  const body = asRecord(root.body) ?? root;
  const nested = asRecord(body.presence) ?? body;
  const kindRaw = nested.open_kind ?? nested.kind;
  const idRaw = nested.open_id ?? nested.id;
  const kind = kindRaw === 'encounter' || kindRaw === 'appointment' ? kindRaw : null;
  const id = asString(idRaw);
  if (!kind || !id) return null;
  return {
    open_kind: kind,
    open_id: id,
    open_status: asString(nested.open_status) || asString(nested.status) || '',
    hub_appointment_id: asString(nested.hub_appointment_id),
    title: asString(nested.title),
    started_at: asString(nested.started_at),
    linked_hospitalization_id: asString(nested.linked_hospitalization_id),
    linked_surgery_id: asString(nested.linked_surgery_id),
    can_complete: nested.can_complete === true,
    can_cancel: nested.can_cancel !== false,
    cancel_block_reason: asString(nested.cancel_block_reason),
    complete_block_reason: asString(nested.complete_block_reason),
    error: asString(nested.error) || asString(body.error) || undefined,
  };
}

export function openClinicalPresenceFromError(err: unknown): OpenClinicalPresenceConflict | null {
  if (!isPetOpenClinicalPresenceError(err)) return null;
  return parseOpenClinicalPresenceConflict(err);
}

export function describeOpenClinicalPresence(conflict: OpenClinicalPresenceConflict): string {
  const title = conflict.title?.trim();
  const when = conflict.started_at
    ? new Date(conflict.started_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
    : null;
  const kindLabel =
    conflict.open_kind === 'encounter'
      ? conflict.open_status === 'waiting'
        ? 'atendimento aguardando'
        : 'atendimento em andamento'
      : 'encaixe na fila';
  const parts = [kindLabel];
  if (title) parts.push(title);
  if (when) parts.push(when);
  if (conflict.started_at) {
    const started = new Date(conflict.started_at);
    const today = new Date();
    if (
      !Number.isNaN(started.getTime()) &&
      (started.getFullYear() !== today.getFullYear() ||
        started.getMonth() !== today.getMonth() ||
        started.getDate() !== today.getDate())
    ) {
      parts.push('de outro dia');
    }
  }
  return parts.join(' · ');
}

export function continueOpenClinicalPresencePath(conflict: OpenClinicalPresenceConflict): string {
  if (conflict.linked_hospitalization_id) {
    return `/hub/clinica/internacoes/${conflict.linked_hospitalization_id}`;
  }
  if (conflict.linked_surgery_id) {
    return `/hub/clinica/cirurgias/${conflict.linked_surgery_id}`;
  }
  if (conflict.open_kind === 'encounter') {
    return `/hub/clinica/atendimentos/${conflict.open_id}`;
  }
  const q = new URLSearchParams();
  q.set('start_appointment_id', conflict.open_id);
  const day = ymdSaoPauloFromIso(conflict.started_at);
  if (day) q.set('date', day);
  return `/hub/clinica?${q.toString()}`;
}
