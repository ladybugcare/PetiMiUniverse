import { supabaseAdmin } from '../../../../config/supabase';
import { checkPermission } from '../../../../middleware/authMiddleware';
import { confirmationApprovalUrl } from '../../../integrations/oauth/confirmUi';
import { isPetmiMcpClinicalHubApprovalRequired } from '../../../integrations/mcp/mcpFeatureFlags';
import {
  hmInSp,
  NOT_ADMIN_REASON_CODES,
  NOT_ADMIN_REASON_LABELS,
  todayYmdSp,
  type NotAdminReasonCode,
} from '../../hospitalizationMedPlan';
import { reconcileHospitalizationMedDoses } from '../../hospitalizationMedPlanService';
import { canAdminHospMedDoses } from '../../hubHospitalizationMedPlanController';
import { resolveStaffIdForUser } from '../../hubStaffResolve';
import {
  consumeConfirmation,
  createConfirmation,
  getConfirmation,
  releaseConfirmation,
} from '../confirmationStore';
import type { ActionContext, ActionResult } from '../types';
import { resolveActiveHospitalization } from './hospitalizationChart';

export const HOSPITALIZATION_EVENT_KINDS = ['vital', 'medication', 'feeding', 'fluid', 'nursing', 'note'] as const;
export type HospitalizationEventKind = (typeof HOSPITALIZATION_EVENT_KINDS)[number];

const KIND_LABEL: Record<HospitalizationEventKind, string> = {
  vital: 'sinais vitais',
  medication: 'medicação avulsa',
  feeding: 'alimentação',
  fluid: 'fluidoterapia',
  nursing: 'enfermagem',
  note: 'nota',
};

const ALLOWED_KEYS: Record<HospitalizationEventKind, string[]> = {
  vital: [
    'weight_kg',
    'temperature_c',
    'heart_rate',
    'respiratory_rate',
    'spo2',
    'blood_pressure',
    'lymph_nodes',
    'general_state',
    'pain',
    'crt',
    'hydration',
    'mucosa',
    'note',
  ],
  medication: ['medication_name', 'dosage', 'route', 'presentation', 'note'],
  feeding: ['food_types', 'food_type', 'amount_g', 'accepted', 'note'],
  fluid: ['fluid_type', 'rate_ml_h', 'volume_ml', 'note'],
  nursing: ['procedures', 'procedure', 'note'],
  note: ['text', 'title', 'note'],
};

function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function alias(value: unknown, map: Record<string, string>): unknown {
  if (typeof value !== 'string') return value;
  return map[fold(value)] ?? value;
}

function aliasList(value: unknown, map: Record<string, string>): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) => alias(item, map));
}

const PAIN = { none: 'none', sem_dor: 'none', leve: 'mild', mild: 'mild', moderada: 'moderate', moderate: 'moderate', intensa: 'severe', severe: 'severe' };
const CRT = { lt2: 'lt2', menor_que_2_s: 'lt2', menos_de_2_s: 'lt2', eq2: 'eq2', '2_s': 'eq2', gt2: 'gt2', maior_que_2_s: 'gt2' };
const ACCEPT = { yes: 'yes', aceitou: 'yes', partial: 'partial', parcial: 'partial', no: 'no', recusou: 'no' };
const FOOD = {
  racao_seca: 'racao_seca',
  racao_umida: 'racao_umida',
  racao_prescrita: 'racao_prescrita',
  dieta_caseira: 'dieta_caseira',
  dieta_natural: 'dieta_natural',
  petiscos: 'petiscos',
  inapetente: 'inapetente',
  jejum: 'jejum',
};
const FLUID = {
  nacl_09: 'nacl_09',
  nacl: 'nacl_09',
  soro: 'nacl_09',
  ringer_lactato: 'ringer_lactato',
  ringer: 'ringer',
  glicose_5: 'glicose_5',
  coloide: 'coloide',
};
const NURSING = {
  curativo: 'curativo',
  sonda: 'sonda',
  fisioterapia: 'fisioterapia',
  higiene: 'higiene',
  monitoramento: 'monitoramento',
  troca_via: 'troca_via',
  posicionamento: 'posicionamento',
};
const REASON: Record<string, NotAdminReasonCode> = {
  recusou: 'recusou',
  recusa: 'recusou',
  vomito: 'vomito',
  vomitou: 'vomito',
  via_indisponivel: 'via_indisponivel',
  medicamento_indisponivel: 'medicamento_indisponivel',
  prescritor_suspendeu: 'prescritor_suspendeu',
  outro: 'outro',
};

export function normalizeNotAdminReason(value: unknown): NotAdminReasonCode | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return REASON[fold(value)] ?? null;
}

export function normalizeDoseTime(value: string): string {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return value.trim();
  return `${match[1]!.padStart(2, '0')}:${match[2]}`;
}

export function stableHospitalizationPayload(value: unknown): string {
  return JSON.stringify(value, (_key, current) => {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return current;
    return Object.fromEntries(Object.entries(current as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
  });
}

export function normalizeHospitalizationEventPayload(
  kind: HospitalizationEventKind,
  raw: Record<string, unknown>,
): { ok: true; payload: Record<string, unknown> } | { ok: false; message: string } {
  const allowed = new Set(ALLOWED_KEYS[kind]);
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'source') continue;
    if (!allowed.has(key)) {
      return { ok: false, message: `Campo ${key} não entra neste tipo de registro.` };
    }
    if (value == null || value === '') continue;
    payload[key] = value;
  }
  if (kind === 'vital') {
    if (payload.pain != null) payload.pain = alias(payload.pain, PAIN);
    if (payload.crt != null) payload.crt = alias(payload.crt, CRT);
  }
  if (kind === 'feeding') {
    if (payload.accepted != null) payload.accepted = alias(payload.accepted, ACCEPT);
    if (payload.food_types != null) payload.food_types = aliasList(payload.food_types, FOOD);
    if (payload.food_type != null) payload.food_type = alias(payload.food_type, FOOD);
  }
  if (kind === 'fluid' && payload.fluid_type != null) payload.fluid_type = alias(payload.fluid_type, FLUID);
  if (kind === 'nursing') {
    if (payload.procedures != null) payload.procedures = aliasList(payload.procedures, NURSING);
    if (payload.procedure != null) payload.procedure = alias(payload.procedure, NURSING);
  }
  if (kind === 'note' && !payload.text && payload.note) payload.text = payload.note;
  if (kind === 'medication' && !String(payload.medication_name ?? '').trim()) {
    return { ok: false, message: 'Informe o nome do medicamento.' };
  }
  if (!Object.keys(payload).length) {
    return { ok: false, message: 'Informe ao menos um dado para registrar.' };
  }
  return { ok: true, payload };
}

function eventPreview(petName: string, kind: HospitalizationEventKind, payload: Record<string, unknown>): string {
  const bits = Object.entries(payload)
    .filter(([key]) => key !== 'note')
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`);
  if (payload.note) bits.push(String(payload.note));
  return `${petName}: registrar ${KIND_LABEL[kind]}${bits.length ? ` (${bits.join('; ')})` : ''}.`;
}

async function pendingDoseForMedication(
  ctx: ActionContext,
  hospitalizationId: string,
  medicationName: string,
): Promise<boolean> {
  try {
    await reconcileHospitalizationMedDoses({ clinicId: ctx.clinicId, hospitalizationId });
  } catch {
    /* a leitura da dose segue mesmo se a reconciliação falhar */
  }
  const { data: doses } = await supabaseAdmin
    .from('hub_hospitalization_med_doses')
    .select('id, order_version_id, status')
    .eq('hospitalization_id', hospitalizationId)
    .eq('clinic_id', ctx.clinicId)
    .eq('task_date', todayYmdSp())
    .eq('status', 'pending');
  const versionIds = [...new Set((doses ?? []).map((row) => String((row as { order_version_id: string }).order_version_id)))];
  if (!versionIds.length) return false;
  const { data: versions } = await supabaseAdmin
    .from('hub_hospitalization_med_order_versions')
    .select('id, medication_name')
    .eq('clinic_id', ctx.clinicId)
    .in('id', versionIds);
  const wanted = fold(medicationName);
  return (versions ?? []).some((row) => fold(String((row as { medication_name?: string }).medication_name ?? '')) === wanted);
}

export async function previewHospitalizationEvent(
  ctx: ActionContext,
  input: {
    pet_name?: string;
    hospitalization_id?: string;
    kind: HospitalizationEventKind;
    payload: Record<string, unknown>;
  },
): Promise<
  | {
      ok: true;
      petName: string;
      hospitalizationId: string;
      kind: HospitalizationEventKind;
      payload: Record<string, unknown>;
      preview: string;
    }
  | { ok: false; result: ActionResult }
> {
  const resolved = await resolveActiveHospitalization(ctx, input);
  if (!resolved.ok) return resolved;
  const normalized = normalizeHospitalizationEventPayload(input.kind, input.payload);
  if (!normalized.ok) {
    return {
      ok: false,
      result: { status: 'validation_error', message: normalized.message, petName: resolved.item.pet_name },
    };
  }
  if (input.kind === 'medication') {
    const planned = await pendingDoseForMedication(
      ctx,
      resolved.item.hospitalization_id,
      String(normalized.payload.medication_name),
    );
    if (planned) {
      return {
        ok: false,
        result: {
          status: 'invalid_state',
          message: `${normalized.payload.medication_name} está no plano de hoje. Use a administração da dose, não a medicação avulsa.`,
          petName: resolved.item.pet_name,
        },
      };
    }
  }
  return {
    ok: true,
    petName: resolved.item.pet_name,
    hospitalizationId: resolved.item.hospitalization_id,
    kind: input.kind,
    payload: normalized.payload,
    preview: eventPreview(resolved.item.pet_name, input.kind, normalized.payload),
  };
}

export async function applyHospitalizationEvent(
  ctx: ActionContext,
  frozen: {
    hospitalizationId: string;
    petName: string;
    kind: HospitalizationEventKind;
    payload: Record<string, unknown>;
  },
): Promise<ActionResult> {
  const allowed = await checkPermission(ctx.userId, ctx.clinicId, 'hub.clinic.write');
  if (!allowed) {
    return { status: 'forbidden', message: 'Sem permissão para registrar na ficha de internação.', petName: frozen.petName };
  }
  const resolved = await resolveActiveHospitalization(ctx, { hospitalization_id: frozen.hospitalizationId });
  if (!resolved.ok) return resolved.result;
  if (frozen.kind === 'medication') {
    const planned = await pendingDoseForMedication(
      ctx,
      frozen.hospitalizationId,
      String(frozen.payload.medication_name ?? ''),
    );
    if (planned) {
      return {
        status: 'invalid_state',
        message: `${frozen.payload.medication_name} está no plano de hoje. Use a administração da dose, não a medicação avulsa.`,
        petName: frozen.petName,
      };
    }
  }
  const staffId = await resolveStaffIdForUser(ctx.clinicId, ctx.userId);
  const { data, error } = await supabaseAdmin
    .from('hub_hospitalization_events')
    .insert({
      hospitalization_id: frozen.hospitalizationId,
      kind: frozen.kind,
      recorded_at: new Date().toISOString(),
      payload: { ...frozen.payload, source: 'chatgpt' },
      hub_staff_member_id: staffId,
    })
    .select('id')
    .single();
  if (error) {
    return { status: 'temporarily_unavailable', message: 'Não consegui registrar na ficha agora.', petName: frozen.petName };
  }
  return {
    status: 'executed',
    message: `${eventPreview(frozen.petName, frozen.kind, frozen.payload)} Registrado na ficha.`,
    petName: frozen.petName,
    data: { event_id: data?.id ?? null, hospitalization_id: frozen.hospitalizationId },
  };
}

type DoseCandidate = {
  dose_id: string;
  medication_name: string;
  time: string;
  scheduled_for: string;
  status: string;
};

async function loadTodayPendingDoses(ctx: ActionContext, hospitalizationId: string): Promise<DoseCandidate[]> {
  try {
    await reconcileHospitalizationMedDoses({ clinicId: ctx.clinicId, hospitalizationId });
  } catch {
    /* segue com as doses já materializadas */
  }
  const { data: doses } = await supabaseAdmin
    .from('hub_hospitalization_med_doses')
    .select('id, order_version_id, status, scheduled_for')
    .eq('hospitalization_id', hospitalizationId)
    .eq('clinic_id', ctx.clinicId)
    .eq('task_date', todayYmdSp())
    .eq('status', 'pending')
    .order('scheduled_for', { ascending: true });
  const versionIds = [...new Set((doses ?? []).map((row) => String((row as { order_version_id: string }).order_version_id)))];
  const { data: versions } = versionIds.length
    ? await supabaseAdmin
        .from('hub_hospitalization_med_order_versions')
        .select('id, medication_name')
        .eq('clinic_id', ctx.clinicId)
        .in('id', versionIds)
    : { data: [] };
  const nameById = new Map(
    (versions ?? []).map((row) => [String((row as { id: string }).id), String((row as { medication_name?: string }).medication_name ?? '')]),
  );
  return (doses ?? []).map((row) => {
    const scheduled = String((row as { scheduled_for: string }).scheduled_for);
    return {
      dose_id: String((row as { id: string }).id),
      medication_name: nameById.get(String((row as { order_version_id: string }).order_version_id)) || 'Medicamento',
      time: hmInSp(new Date(scheduled)),
      scheduled_for: scheduled,
      status: String((row as { status: string }).status),
    };
  });
}

export async function previewHospitalizationDose(
  ctx: ActionContext,
  input: {
    pet_name?: string;
    hospitalization_id?: string;
    dose_id?: string;
    medication_name?: string;
    time?: string;
    outcome: 'administered' | 'not_administered';
    reason_code?: string | null;
    notes?: string | null;
  },
): Promise<
  | {
      ok: true;
      petName: string;
      hospitalizationId: string;
      doseId: string;
      medicationName: string;
      time: string;
      outcome: 'administered' | 'not_administered';
      reasonCode: NotAdminReasonCode | null;
      notes: string | null;
      preview: string;
    }
  | { ok: false; result: ActionResult }
> {
  if (!(await canAdminHospMedDoses(ctx.userId, ctx.clinicId))) {
    return { ok: false, result: { status: 'forbidden', message: 'Sem permissão para registrar administração de dose.' } };
  }
  const resolved = await resolveActiveHospitalization(ctx, input);
  if (!resolved.ok) return resolved;
  const reason = input.outcome === 'not_administered' ? normalizeNotAdminReason(input.reason_code) : null;
  if (input.outcome === 'not_administered' && !reason) {
    return {
      ok: false,
      result: {
        status: 'validation_error',
        message: `Informe o motivo: ${NOT_ADMIN_REASON_CODES.map((code) => NOT_ADMIN_REASON_LABELS[code]).join(', ')}.`,
        petName: resolved.item.pet_name,
      },
    };
  }
  if (reason === 'outro' && !input.notes?.trim()) {
    return {
      ok: false,
      result: {
        status: 'validation_error',
        message: 'Quando o motivo é outro, informe a observação.',
        petName: resolved.item.pet_name,
      },
    };
  }
  const pending = await loadTodayPendingDoses(ctx, resolved.item.hospitalization_id);
  let match = input.dose_id ? pending.filter((dose) => dose.dose_id === input.dose_id) : pending;
  if (!input.dose_id) {
    if (!input.medication_name?.trim()) {
      return {
        ok: false,
        result: { status: 'validation_error', message: 'Informe a dose ou o nome do medicamento.', petName: resolved.item.pet_name },
      };
    }
    const wanted = fold(input.medication_name);
    match = match.filter((dose) => fold(dose.medication_name) === wanted);
    const time = input.time?.trim() ? normalizeDoseTime(input.time) : '';
    if (time) match = match.filter((dose) => dose.time === time);
  }
  if (match.length === 0) {
    return {
      ok: false,
      result: {
        status: 'not_found',
        message: 'Não encontrei dose pendente com esses dados hoje.',
        petName: resolved.item.pet_name,
      },
    };
  }
  if (match.length > 1) {
    return {
      ok: false,
      result: {
        status: 'needs_disambiguation',
        message: `Há mais de uma dose pendente: ${match.map((dose) => `${dose.medication_name} ${dose.time}`).join(', ')}.`,
        petName: resolved.item.pet_name,
        data: { candidates: match },
      },
    };
  }
  const dose = match[0]!;
  const preview =
    input.outcome === 'administered'
      ? `${resolved.item.pet_name}: registrar ${dose.medication_name} das ${dose.time} como administrada.`
      : `${resolved.item.pet_name}: registrar ${dose.medication_name} das ${dose.time} como não administrada (${NOT_ADMIN_REASON_LABELS[reason!]}).`;
  return {
    ok: true,
    petName: resolved.item.pet_name,
    hospitalizationId: resolved.item.hospitalization_id,
    doseId: dose.dose_id,
    medicationName: dose.medication_name,
    time: dose.time,
    outcome: input.outcome,
    reasonCode: reason,
    notes: input.notes?.trim() || null,
    preview,
  };
}

export async function applyHospitalizationDose(
  ctx: ActionContext,
  frozen: {
    hospitalizationId: string;
    petName: string;
    doseId: string;
    outcome: 'administered' | 'not_administered';
    reasonCode: string | null;
    notes: string | null;
    confirmationId: string;
  },
): Promise<ActionResult> {
  if (!(await canAdminHospMedDoses(ctx.userId, ctx.clinicId))) {
    return { status: 'forbidden', message: 'Sem permissão para registrar administração de dose.', petName: frozen.petName };
  }
  const resolved = await resolveActiveHospitalization(ctx, { hospitalization_id: frozen.hospitalizationId });
  if (!resolved.ok) return resolved.result;
  const staffId = await resolveStaffIdForUser(ctx.clinicId, ctx.userId);
  const { data, error } = await supabaseAdmin.rpc('hub_complete_hospitalization_med_dose', {
    p_dose_id: frozen.doseId,
    p_clinic_id: ctx.clinicId,
    p_actor_user_id: ctx.userId,
    p_outcome: frozen.outcome,
    p_administered_at: new Date().toISOString(),
    p_notes: frozen.notes,
    p_reason_code: frozen.reasonCode,
    p_reason_notes: frozen.notes,
    p_staff_member_id: staffId,
    p_idempotency_key: frozen.confirmationId,
  });
  if (error) {
    const msg = error.message || '';
    if (msg.includes('já finalizada')) {
      return { status: 'already_applied', message: 'Essa dose já foi registrada.', petName: frozen.petName };
    }
    return { status: 'temporarily_unavailable', message: 'Não consegui registrar a dose agora.', petName: frozen.petName };
  }
  const eventId = (data as { event_id?: string | null } | null)?.event_id;
  if (eventId) {
    try {
      const { data: event } = await supabaseAdmin
        .from('hub_hospitalization_events')
        .select('payload')
        .eq('id', eventId)
        .maybeSingle();
      const payload = {
        ...(((event as { payload?: Record<string, unknown> } | null)?.payload ?? {}) as Record<string, unknown>),
        source: 'chatgpt',
      };
      await supabaseAdmin.from('hub_hospitalization_events').update({ payload }).eq('id', eventId);
    } catch (err) {
      console.error('applyHospitalizationDose source', err);
    }
  }
  if (frozen.outcome === 'administered' && !(data as { idempotent?: boolean } | null)?.idempotent) {
    try {
      const { data: hosp } = await supabaseAdmin
        .from('hub_hospitalizations')
        .select('hub_encounter_id')
        .eq('id', frozen.hospitalizationId)
        .eq('clinic_id', ctx.clinicId)
        .maybeSingle();
      const encounterId = (hosp as { hub_encounter_id?: string | null } | null)?.hub_encounter_id;
      if (encounterId) {
        const { syncOpenComandasAfterEncounterChargeableChange } = await import('../../hubComandasController.js');
        await syncOpenComandasAfterEncounterChargeableChange(ctx.clinicId, encounterId);
      }
    } catch (err) {
      console.error('applyHospitalizationDose sync', err);
    }
  }
  return {
    status: 'executed',
    message:
      frozen.outcome === 'administered'
        ? `Dose registrada como administrada em ${frozen.petName}.`
        : `Dose registrada como não administrada em ${frozen.petName}.`,
    petName: frozen.petName,
    data: { result: data ?? null, hospitalization_id: frozen.hospitalizationId, dose_id: frozen.doseId },
  };
}

export async function confirmHospitalizationWrite(
  ctx: ActionContext,
  opts: {
    actionId: string;
    confirmationId?: string;
    preview: string;
    payload: Record<string, unknown>;
    entityIds: Record<string, string | null>;
    petName: string;
    samePayload: (pending: Record<string, unknown>) => boolean;
    apply: (payload: Record<string, unknown>) => Promise<ActionResult>;
    changedMessage: string;
  },
): Promise<ActionResult> {
  if (ctx.provider !== 'chatgpt') {
    return opts.apply(opts.payload);
  }
  const hubApproval = isPetmiMcpClinicalHubApprovalRequired();
  if (!opts.confirmationId) {
    const confirmation = await createConfirmation({
      userId: ctx.userId,
      clinicId: ctx.clinicId,
      unitId: ctx.unitId,
      actionId: opts.actionId,
      payload: opts.payload,
      entityIds: opts.entityIds,
      connectionId: ctx.connectionId,
      requiresHumanApproval: hubApproval,
      ttlMs: 5 * 60 * 1000,
    });
    if (hubApproval) {
      return {
        status: 'needs_confirmation',
        message: `${opts.preview} Aprove no PetMi: ${confirmationApprovalUrl(confirmation.id)}`,
        confirmationId: confirmation.id,
        petName: opts.petName,
        data: {
          confirmation_id: confirmation.id,
          approval_url: confirmationApprovalUrl(confirmation.id),
          preview: opts.preview,
          expires_at: confirmation.expiresAt,
        },
      };
    }
    return {
      status: 'needs_confirmation',
      message: `${opts.preview} Peça ao profissional para confirmar nesta conversa. Só então chame de novo com os mesmos dados e confirmation_id. Não envie link, login nem JSON. Uma chamada de ferramenta sozinha não prova a aprovação.`,
      confirmationId: confirmation.id,
      petName: opts.petName,
      data: { confirmation_id: confirmation.id, preview: opts.preview, expires_at: confirmation.expiresAt },
    };
  }

  const pending = await getConfirmation(opts.confirmationId);
  if (!pending || pending.actionId !== opts.actionId) {
    return { status: 'invalid_state', message: 'Confirmação não encontrada.' };
  }
  if (pending.connectionId && ctx.connectionId && pending.connectionId !== ctx.connectionId) {
    return { status: 'forbidden', message: 'A confirmação pertence a outra conexão.' };
  }
  if (pending.requiresHumanApproval && !pending.humanApprovedAt) {
    return {
      status: 'needs_confirmation',
      message: `Ainda falta a aprovação no PetMi: ${confirmationApprovalUrl(pending.id)}`,
      confirmationId: pending.id,
      data: { approval_url: confirmationApprovalUrl(pending.id) },
    };
  }
  if (!opts.samePayload(pending.payload)) {
    return { status: 'invalid_state', message: opts.changedMessage };
  }
  const consumed = await consumeConfirmation({
    confirmationId: opts.confirmationId,
    userId: ctx.userId,
    clinicId: ctx.clinicId,
    unitId: ctx.unitId,
    actionId: opts.actionId,
    payload: pending.payload,
    connectionId: ctx.connectionId,
  });
  if (!consumed.ok) {
    return {
      status: consumed.reason === 'not_approved' ? 'needs_confirmation' : 'invalid_state',
      message: consumed.reason === 'expired' ? 'Confirmação expirada. Prepare de novo.' : 'Esta confirmação não pode ser usada.',
    };
  }
  const written = await opts.apply(pending.payload);
  if (written.status !== 'executed' && written.status !== 'already_applied') {
    await releaseConfirmation(opts.confirmationId);
  }
  return written;
}

export function hospitalizationWriteCatalog() {
  return {
    event_kinds: HOSPITALIZATION_EVENT_KINDS,
    event_fields: ALLOWED_KEYS,
    dose_outcomes: ['administered', 'not_administered'],
    not_administered_reasons: NOT_ADMIN_REASON_CODES.map((code) => ({
      code,
      label: NOT_ADMIN_REASON_LABELS[code],
    })),
  };
}
