import { supabaseAdmin } from '../../../../config/supabase';
import { checkPermission } from '../../../../middleware/authMiddleware';
import { getBoundDraft } from '../../clinical/clinicalDraftStore';
import { resolveCareLocation } from '../../hubCareLocation';
import { recordTimelineEvent } from '../../hubClinicalTimelineController';
import { resolveStaffIdForUser } from '../../hubStaffResolve';
import type { ActionContext, ActionResult } from '../types';
import { findOpenEncounterByPetName } from './encounterClinicalPatch';

export type SolicitationTargetInput = {
  pet_name?: string;
  encounter_id?: string;
  context_id?: string;
  draft_id?: string;
};

type EncounterTarget = {
  encounterId: string;
  petId: string;
  petName: string;
  guardianId: string | null;
  caseId: string | null;
  staffId: string | null;
  careLocationKind: 'own_unit' | 'partner_clinic';
  partnerClinicId: string | null;
};

export type PrescriptionItemInput = {
  medication_name: string;
  presentation?: string;
  concentration?: string;
  quantity?: string;
  posology?: string;
  dosage?: string;
  frequency?: string;
  duration?: string;
  instructions?: string;
  use_route?: string;
};

export type ExamRequestInput = {
  exam_type: string;
  lab_kind?: string;
  lab_name?: string;
  urgency?: 'routine' | 'urgent';
  clinical_indication?: string;
  fasting_required?: boolean;
  collection_instructions?: string;
  notes?: string;
};

export type ReferralInput = {
  specialty: string;
  referral_reason: string;
  specialist_name?: string;
  specialist_contact?: string;
  clinical_summary?: string;
  priority?: 'routine' | 'urgent';
  notes?: string;
};

function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function text(value: unknown): string | null {
  if (value == null) return null;
  const next = String(value).trim();
  return next || null;
}

export async function resolveOpenEncounterForSolicitation(
  ctx: ActionContext,
  input: SolicitationTargetInput,
): Promise<{ ok: true; target: EncounterTarget } | { ok: false; result: ActionResult }> {
  let encounterId = input.encounter_id;
  let petName = input.pet_name ?? null;

  if (input.context_id || input.draft_id) {
    if (!ctx.connectionId) {
      return { ok: false, result: { status: 'forbidden', message: 'Contexto clínico exige conexão OAuth.' } };
    }
    const bound = await getBoundDraft({
      connectionId: ctx.connectionId,
      userId: ctx.userId,
      clinicId: ctx.clinicId,
      unitId: ctx.unitId,
      contextId: input.context_id,
      draftId: input.draft_id,
    });
    if (!bound.ok) return { ok: false, result: { status: 'invalid_state', message: bound.message } };
    if (encounterId && encounterId !== bound.draft.encounterId) {
      return {
        ok: false,
        result: { status: 'validation_error', message: 'O atendimento informado não corresponde ao contexto clínico.' },
      };
    }
    encounterId = bound.draft.encounterId;
  }

  if (!encounterId) {
    if (!petName?.trim()) {
      return {
        ok: false,
        result: { status: 'validation_error', message: 'Informe o pet, o atendimento ou o contexto clínico.' },
      };
    }
    const found = await findOpenEncounterByPetName({
      clinicId: ctx.clinicId,
      unitId: ctx.unitId,
      petName,
    });
    if (found.kind === 'error') {
      return { ok: false, result: { status: 'temporarily_unavailable', message: found.message } };
    }
    if (found.kind === 'none') {
      return {
        ok: false,
        result: {
          status: 'not_found',
          message: `Não encontrei atendimento clínico aberto para ${petName} nesta unidade.`,
          petName,
        },
      };
    }
    if (found.kind === 'homonyms') {
      return {
        ok: false,
        result: {
          status: 'needs_disambiguation',
          message: 'Há mais de um pet com esse nome em atendimento. Informe encounter_id.',
          data: { candidates: found.pets },
          petName,
        },
      };
    }
    encounterId = found.encounterId;
    petName = found.petName;
  }

  const { data, error } = await supabaseAdmin
    .from('hub_encounters')
    .select(
      'id, pet_id, unit_id, status, guardian_id, hub_case_id, hub_staff_member_id, care_location_kind, hub_partner_clinic_id, hub_pets(name)',
    )
    .eq('id', encounterId)
    .eq('clinic_id', ctx.clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) {
    return { ok: false, result: { status: 'temporarily_unavailable', message: 'Não consegui abrir o atendimento agora.' } };
  }
  if (!data) return { ok: false, result: { status: 'not_found', message: 'Atendimento não encontrado.' } };
  const row = data as Record<string, unknown>;
  if (row.unit_id !== ctx.unitId) {
    return { ok: false, result: { status: 'forbidden', message: 'Atendimento de outra unidade ou sem unidade.' } };
  }
  if (row.status !== 'waiting' && row.status !== 'in_progress') {
    return {
      ok: false,
      result: { status: 'invalid_state', message: 'Só atendimento aberto recebe receita, exame ou encaminhamento pelo assistente.' },
    };
  }
  if (!row.pet_id) {
    return { ok: false, result: { status: 'invalid_state', message: 'Este atendimento ainda não tem pet identificado.' } };
  }
  const pet = row.hub_pets as { name?: string } | { name?: string }[] | null;
  const resolvedName = Array.isArray(pet) ? pet[0]?.name : pet?.name;
  if (petName?.trim() && resolvedName) {
    const { normalizePetName } = await import('../../voice/normalizePetName');
    if (normalizePetName(petName) !== normalizePetName(resolvedName)) {
      return {
        ok: false,
        result: { status: 'validation_error', message: 'O nome do pet não corresponde ao atendimento informado.' },
      };
    }
  }
  let guardianId = (row.guardian_id as string | null) ?? null;
  if (!guardianId) {
    const { data: link } = await supabaseAdmin
      .from('hub_pet_guardians')
      .select('guardian_id')
      .eq('pet_id', String(row.pet_id))
      .order('role', { ascending: true })
      .limit(1)
      .maybeSingle();
    guardianId = (link?.guardian_id as string | null | undefined) ?? null;
  }
  return {
    ok: true,
    target: {
      encounterId: String(row.id),
      petId: String(row.pet_id),
      petName: resolvedName || petName || 'Paciente',
      guardianId,
      caseId: (row.hub_case_id as string | null) ?? null,
      staffId: (row.hub_staff_member_id as string | null) ?? null,
      careLocationKind: row.care_location_kind === 'partner_clinic' ? 'partner_clinic' : 'own_unit',
      partnerClinicId: (row.hub_partner_clinic_id as string | null) ?? null,
    },
  };
}

async function canWrite(ctx: ActionContext): Promise<boolean> {
  return checkPermission(ctx.userId, ctx.clinicId, 'hub.clinic.write');
}

async function actorStaff(ctx: ActionContext, target: EncounterTarget): Promise<string | null> {
  if (target.staffId) return target.staffId;
  return resolveStaffIdForUser(ctx.clinicId, ctx.userId);
}

function prescriptionLine(item: PrescriptionItemInput): string {
  const bits = [item.medication_name];
  if (item.concentration || item.dosage) bits.push(item.concentration || item.dosage || '');
  if (item.presentation) bits.push(item.presentation);
  if (item.use_route) bits.push(`via ${item.use_route}`);
  const posology = item.posology || item.frequency;
  if (posology) bits.push(posology);
  if (item.duration) bits.push(`por ${item.duration}`);
  if (item.quantity) bits.push(`quantidade ${item.quantity}`);
  if (item.instructions) bits.push(item.instructions);
  return bits.filter(Boolean).join(', ');
}

function withoutUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, current]) => current !== undefined)) as T;
}

function normalizePrescriptionItem(item: PrescriptionItemInput): PrescriptionItemInput {
  const clean = (value?: string) => {
    const next = value?.trim();
    return next || undefined;
  };
  return withoutUndefined({
    medication_name: item.medication_name.trim(),
    presentation: clean(item.presentation),
    concentration: clean(item.concentration),
    quantity: clean(item.quantity),
    posology: clean(item.posology),
    dosage: clean(item.dosage),
    frequency: clean(item.frequency),
    duration: clean(item.duration),
    instructions: clean(item.instructions),
    use_route: clean(item.use_route),
  });
}

type PrescriptionRow = {
  id: string;
  status: string;
  prescribed_at?: string | null;
  created_at?: string | null;
};

class SolicitationReadError extends Error {}

async function loadEncounterPrescriptions(ctx: ActionContext, target: EncounterTarget): Promise<PrescriptionRow[]> {
  const { data, error } = await supabaseAdmin
    .from('hub_prescriptions')
    .select('id, status, prescribed_at, created_at, updated_at')
    .eq('clinic_id', ctx.clinicId)
    .eq('hub_encounter_id', target.encounterId)
    .eq('pet_id', target.petId)
    .is('deleted_at', null)
    .order('prescribed_at', { ascending: false });
  if (error) throw new SolicitationReadError(error.message);
  return (data ?? []) as PrescriptionRow[];
}

async function loadPrescriptionItems(prescriptionId: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_prescription_items')
    .select('id, medication_name, concentration, dosage, presentation, use_route, posology, frequency, duration, quantity, instructions, order_index')
    .eq('prescription_id', prescriptionId)
    .order('order_index', { ascending: true });
  if (error) throw new SolicitationReadError(error.message);
  return (data ?? []) as Array<Record<string, unknown>>;
}

function prescriptionItemKey(name: unknown, posology: unknown, frequency: unknown): string {
  return `${fold(String(name ?? ''))}|${fold(String(posology || frequency || ''))}`;
}

export async function previewPrescriptionItems(
  ctx: ActionContext,
  input: SolicitationTargetInput & { items: PrescriptionItemInput[] },
): Promise<
  | {
      ok: true;
      target: EncounterTarget;
      items: PrescriptionItemInput[];
      prescriptionId: string | null;
      prescriptionState: string;
      preview: string;
    }
  | { ok: false; result: ActionResult }
> {
  if (!(await canWrite(ctx))) {
    return { ok: false, result: { status: 'forbidden', message: 'Sem permissão para incluir itens na receita.' } };
  }
  const resolved = await resolveOpenEncounterForSolicitation(ctx, input);
  if (!resolved.ok) return resolved;
  const items = input.items.map(normalizePrescriptionItem).filter((item) => item.medication_name);
  if (!items.length) {
    return { ok: false, result: { status: 'validation_error', message: 'Informe ao menos um medicamento.', petName: resolved.target.petName } };
  }
  let prescriptions: PrescriptionRow[];
  try {
    prescriptions = await loadEncounterPrescriptions(ctx, resolved.target);
  } catch {
    return { ok: false, result: { status: 'temporarily_unavailable', message: 'Não consegui ler a receita agora.', petName: resolved.target.petName } };
  }
  if (prescriptions.some((row) => row.status === 'issued')) {
    return {
      ok: false,
      result: {
        status: 'invalid_state',
        message: 'A receita deste atendimento já foi emitida. O assistente não altera documento emitido. Revise no Hub.',
        petName: resolved.target.petName,
      },
    };
  }
  const existing = prescriptions.find((row) => row.status === 'draft' || row.status === 'active') ?? null;
  let existingItems: Array<Record<string, unknown>>;
  try {
    existingItems = existing ? await loadPrescriptionItems(existing.id) : [];
  } catch {
    return { ok: false, result: { status: 'temporarily_unavailable', message: 'Não consegui ler a receita agora.', petName: resolved.target.petName } };
  }
  const existingKeys = new Set(
    existingItems.map((row) => prescriptionItemKey(row.medication_name, row.posology, row.frequency)),
  );
  const duplicates: PrescriptionItemInput[] = [];
  const fresh: PrescriptionItemInput[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const key = prescriptionItemKey(item.medication_name, item.posology, item.frequency);
    if (existingKeys.has(key) || seen.has(key)) {
      duplicates.push(item);
      continue;
    }
    seen.add(key);
    fresh.push(item);
  }
  if (!fresh.length) {
    return {
      ok: false,
      result: {
        status: 'already_applied',
        message: `${duplicates.map((item) => item.medication_name).join(', ')} já está na receita deste atendimento.`,
        petName: resolved.target.petName,
      },
    };
  }
  const missingPosology = fresh.filter((item) => !item.posology && !item.frequency);
  const lines = fresh.map((item) => `- ${prescriptionLine(item)}`);
  const notes: string[] = [];
  if (duplicates.length) notes.push(`Já estavam na receita e não serão repetidos: ${duplicates.map((item) => item.medication_name).join(', ')}.`);
  if (missingPosology.length) {
    notes.push(`Sem posologia: ${missingPosology.map((item) => item.medication_name).join(', ')}. O veterinário revisa antes de emitir.`);
  }
  notes.push('Os itens ficam na receita do atendimento. O PDF e o link validável só são emitidos pelo veterinário no Hub.');
  return {
    ok: true,
    target: resolved.target,
    items: fresh,
    prescriptionId: existing?.id ?? null,
    prescriptionState: JSON.stringify({
      prescriptions: prescriptions.map((row) => [row.id, row.status, (row as PrescriptionRow & { updated_at?: string }).updated_at ?? null]),
      items: existingItems.map((row) => [
        row.id,
        row.medication_name,
        row.posology,
        row.frequency,
        row.concentration,
        row.dosage,
        row.duration,
        row.instructions,
        row.use_route,
        row.order_index,
      ]),
    }),
    preview: `${resolved.target.petName}: incluir na receita\n${lines.join('\n')}\n${notes.join(' ')}`,
  };
}

export async function applyPrescriptionItems(
  ctx: ActionContext,
  frozen: {
    encounterId: string;
    petName: string;
    items: PrescriptionItemInput[];
    prescriptionId: string | null;
    prescriptionState: string;
  },
): Promise<ActionResult> {
  const preview = await previewPrescriptionItems(ctx, { encounter_id: frozen.encounterId, items: frozen.items });
  if (!preview.ok) return preview.result;
  if (preview.prescriptionState !== frozen.prescriptionState) {
    return {
      status: 'resource_conflict',
      message: 'A receita mudou depois da preparação. Prepare de novo.',
      petName: frozen.petName,
    };
  }
  const target = preview.target;
  const staffId = await actorStaff(ctx, target);
  let prescriptionId = preview.prescriptionId;
  let baseOrder = 0;
  const createdPrescription = !prescriptionId;
  if (prescriptionId) {
    let current: Array<Record<string, unknown>>;
    try {
      current = await loadPrescriptionItems(prescriptionId);
    } catch {
      return { status: 'temporarily_unavailable', message: 'Não consegui ler a receita agora.', petName: target.petName };
    }
    baseOrder = current.reduce((max, row) => Math.max(max, Number(row.order_index ?? -1) + 1), 0);
  } else {
    const { data, error } = await supabaseAdmin
      .from('hub_prescriptions')
      .insert({
        clinic_id: ctx.clinicId,
        pet_id: target.petId,
        hub_encounter_id: target.encounterId,
        hub_case_id: target.caseId,
        hub_staff_member_id: staffId,
        guardian_id: target.guardianId,
        status: 'active',
      })
      .select('id')
      .single();
    if (error || !data) {
      return { status: 'temporarily_unavailable', message: 'Não consegui incluir os itens na receita agora.', petName: target.petName };
    }
    prescriptionId = String((data as { id: string }).id);
  }
  const rows = preview.items.map((item, index) => ({
    prescription_id: prescriptionId,
    medication_name: item.medication_name,
    presentation: item.presentation ?? null,
    concentration: item.concentration ?? item.dosage ?? null,
    quantity: item.quantity ?? null,
    posology: item.posology ?? item.frequency ?? null,
    dosage: item.dosage ?? item.concentration ?? null,
    frequency: item.frequency ?? item.posology ?? null,
    duration: item.duration ?? null,
    instructions: item.instructions ?? null,
    administration: 'home_use',
    use_route: item.use_route ?? null,
    medication_kind: 'veterinary',
    order_index: baseOrder + index,
  }));
  const { error } = await supabaseAdmin.from('hub_prescription_items').insert(rows);
  if (error) {
    if (createdPrescription && prescriptionId) {
      await supabaseAdmin
        .from('hub_prescriptions')
        .delete()
        .eq('id', prescriptionId)
        .eq('clinic_id', ctx.clinicId);
    }
    return { status: 'temporarily_unavailable', message: 'Não consegui incluir os itens na receita agora.', petName: target.petName };
  }
  void recordTimelineEvent({
    clinic_id: ctx.clinicId,
    pet_id: target.petId,
    hub_case_id: target.caseId,
    hub_encounter_id: target.encounterId,
    event_type: 'note',
    ref_type: 'prescription',
    ref_id: prescriptionId,
    title: `Itens incluídos na receita pelo assistente (${preview.items.length})`,
    body: preview.items.map((item) => item.medication_name).join(', '),
    created_by: staffId,
  });
  return {
    status: 'executed',
    message: `${target.petName}: ${preview.items.map((item) => item.medication_name).join(', ')} incluído na receita. O documento ainda não foi emitido; o veterinário emite o PDF no Hub.`,
    petName: target.petName,
    encounterId: target.encounterId,
    data: { prescription_id: prescriptionId, items: preview.items.map((item) => item.medication_name), issued: false },
  };
}

function normalizeExam(exam: ExamRequestInput): ExamRequestInput {
  const clean = (value?: string) => value?.trim() || undefined;
  return withoutUndefined({
    exam_type: exam.exam_type.trim(),
    lab_kind: ['external', 'externo', 'laboratorio externo', 'laboratorio_externo'].includes(fold(exam.lab_kind ?? ''))
      ? 'external'
      : 'internal',
    lab_name: clean(exam.lab_name),
    urgency: exam.urgency === 'urgent' ? 'urgent' : 'routine',
    clinical_indication: clean(exam.clinical_indication),
    fasting_required: exam.fasting_required === true,
    collection_instructions: clean(exam.collection_instructions),
    notes: clean(exam.notes),
  });
}

async function loadEncounterExams(ctx: ActionContext, target: EncounterTarget) {
  const { data, error } = await supabaseAdmin
    .from('hub_clinical_exams')
    .select('id, exam_type, lab_kind, status, document_status, updated_at')
    .eq('clinic_id', ctx.clinicId)
    .eq('hub_encounter_id', target.encounterId)
    .eq('pet_id', target.petId)
    .is('deleted_at', null);
  if (error) throw new SolicitationReadError(error.message);
  return (data ?? []) as Array<Record<string, unknown>>;
}

function examLine(exam: ExamRequestInput): string {
  const bits = [exam.exam_type, exam.lab_kind === 'external' ? 'laboratório externo' : 'laboratório interno'];
  if (exam.lab_name) bits.push(exam.lab_name);
  if (exam.urgency === 'urgent') bits.push('urgente');
  if (exam.fasting_required) bits.push('jejum');
  if (exam.clinical_indication) bits.push(`indicação: ${exam.clinical_indication}`);
  if (exam.collection_instructions) bits.push(exam.collection_instructions);
  if (exam.notes) bits.push(exam.notes);
  return bits.join(', ');
}

export async function previewExamRequests(
  ctx: ActionContext,
  input: SolicitationTargetInput & { exams: ExamRequestInput[] },
): Promise<
  | { ok: true; target: EncounterTarget; exams: ExamRequestInput[]; examState: string; preview: string }
  | { ok: false; result: ActionResult }
> {
  if (!(await canWrite(ctx))) {
    return { ok: false, result: { status: 'forbidden', message: 'Sem permissão para incluir solicitação de exame.' } };
  }
  const resolved = await resolveOpenEncounterForSolicitation(ctx, input);
  if (!resolved.ok) return resolved;
  const unknownLab = input.exams.find(
    (exam) =>
      exam.lab_kind?.trim() &&
      !['internal', 'interno', 'external', 'externo', 'laboratorio interno', 'laboratorio externo'].includes(
        fold(exam.lab_kind),
      ),
  );
  if (unknownLab) {
    return {
      ok: false,
      result: {
        status: 'validation_error',
        message: 'Informe o laboratório como internal ou external.',
        petName: resolved.target.petName,
      },
    };
  }
  const exams = input.exams.map(normalizeExam).filter((exam) => exam.exam_type);
  if (!exams.length) {
    return { ok: false, result: { status: 'validation_error', message: 'Informe ao menos um exame.', petName: resolved.target.petName } };
  }
  let current: Array<Record<string, unknown>>;
  try {
    current = await loadEncounterExams(ctx, resolved.target);
  } catch {
    return { ok: false, result: { status: 'temporarily_unavailable', message: 'Não consegui ler os exames agora.', petName: resolved.target.petName } };
  }
  const active = current.filter((row) => row.status !== 'cancelled' && row.document_status !== 'cancelled');
  const keys = new Set(active.map((row) => `${fold(String(row.exam_type ?? ''))}|${row.lab_kind === 'external' ? 'external' : 'internal'}`));
  const duplicates = exams.filter((exam) => keys.has(`${fold(exam.exam_type)}|${exam.lab_kind}`));
  const fresh: ExamRequestInput[] = [];
  const seen = new Set<string>();
  for (const exam of exams) {
    const key = `${fold(exam.exam_type)}|${exam.lab_kind}`;
    if (keys.has(key) || seen.has(key)) continue;
    seen.add(key);
    fresh.push(exam);
  }
  if (!fresh.length) {
    return {
      ok: false,
      result: {
        status: 'already_applied',
        message: `${duplicates.map((exam) => exam.exam_type).join(', ') || 'Esse exame'} já está solicitado neste atendimento.`,
        petName: resolved.target.petName,
      },
    };
  }
  const notes = ['A solicitação fica no atendimento e não gera cobrança. O PDF e o link validável só são emitidos pelo veterinário no Hub.'];
  if (duplicates.length) notes.unshift(`Já solicitados e não repetidos: ${duplicates.map((exam) => exam.exam_type).join(', ')}.`);
  return {
    ok: true,
    target: resolved.target,
    exams: fresh,
    examState: current.map((row) => `${row.id}:${row.status}:${row.document_status}:${row.updated_at}`).sort().join('|'),
    preview: `${resolved.target.petName}: solicitar exame\n${fresh.map((exam) => `- ${examLine(exam)}`).join('\n')}\n${notes.join(' ')}`,
  };
}

export async function applyExamRequests(
  ctx: ActionContext,
  frozen: { encounterId: string; petName: string; exams: ExamRequestInput[]; examState: string },
): Promise<ActionResult> {
  const preview = await previewExamRequests(ctx, { encounter_id: frozen.encounterId, exams: frozen.exams });
  if (!preview.ok) return preview.result;
  if (preview.examState !== frozen.examState) {
    return { status: 'resource_conflict', message: 'As solicitações de exame mudaram depois da preparação. Prepare de novo.', petName: frozen.petName };
  }
  const target = preview.target;
  const care = await resolveCareLocation({
    clinicId: ctx.clinicId,
    care_location_kind: target.careLocationKind,
    hub_partner_clinic_id: target.partnerClinicId,
    unit_id: null,
    allowNullUnit: true,
  });
  if (!care.ok) {
    return { status: 'invalid_state', message: care.error, petName: target.petName };
  }
  const staffId = await actorStaff(ctx, target);
  const rows = preview.exams.map((exam) => ({
    clinic_id: ctx.clinicId,
    pet_id: target.petId,
    hub_case_id: target.caseId,
    hub_encounter_id: target.encounterId,
    guardian_id: target.guardianId,
    exam_type: exam.exam_type,
    lab_kind: exam.lab_kind,
    lab_name: exam.lab_kind === 'internal' ? exam.lab_name ?? null : null,
    external_lab_name: exam.lab_kind === 'external' ? exam.lab_name ?? null : null,
    requested_by: staffId,
    urgency: exam.urgency,
    clinical_indication: exam.clinical_indication ?? null,
    fasting_required: exam.fasting_required === true,
    collection_instructions: exam.collection_instructions ?? null,
    notes: exam.notes ?? null,
    metadata: { source: 'chatgpt' },
    care_location_kind: care.value.care_location_kind,
    hub_partner_clinic_id: care.value.hub_partner_clinic_id,
    status: 'requested',
    document_status: 'active',
  }));
  const { data, error } = await supabaseAdmin.from('hub_clinical_exams').insert(rows).select('id, exam_type');
  if (error) {
    return { status: 'temporarily_unavailable', message: 'Não consegui incluir a solicitação de exame agora.', petName: target.petName };
  }
  for (const row of (data ?? []) as Array<{ id: string; exam_type: string }>) {
    void recordTimelineEvent({
      clinic_id: ctx.clinicId,
      pet_id: target.petId,
      hub_case_id: target.caseId,
      hub_encounter_id: target.encounterId,
      event_type: 'exam_requested',
      ref_type: 'exam',
      ref_id: row.id,
      title: `Exame solicitado pelo assistente: ${row.exam_type}`,
      created_by: staffId,
    });
  }
  return {
    status: 'executed',
    message: `${target.petName}: ${preview.exams.map((exam) => exam.exam_type).join(', ')} incluído na solicitação de exames. Não gera cobrança. O documento ainda não foi emitido; o veterinário emite o PDF no Hub.`,
    petName: target.petName,
    encounterId: target.encounterId,
    data: { exams: (data ?? []).map((row) => (row as { id: string }).id), issued: false, charge: false },
  };
}

function normalizeReferral(input: ReferralInput): ReferralInput {
  const clean = (value?: string) => value?.trim() || undefined;
  return withoutUndefined({
    specialty: input.specialty.trim(),
    referral_reason: input.referral_reason.trim(),
    specialist_name: clean(input.specialist_name),
    specialist_contact: clean(input.specialist_contact),
    clinical_summary: clean(input.clinical_summary),
    priority: input.priority === 'urgent' ? 'urgent' : 'routine',
    notes: clean(input.notes),
  });
}

async function loadEncounterReferrals(ctx: ActionContext, target: EncounterTarget) {
  const { data, error } = await supabaseAdmin
    .from('hub_clinical_specialist_referrals')
    .select('id, specialty, referral_reason, status, updated_at')
    .eq('clinic_id', ctx.clinicId)
    .eq('hub_encounter_id', target.encounterId)
    .eq('pet_id', target.petId)
    .is('deleted_at', null);
  if (error) throw new SolicitationReadError(error.message);
  return (data ?? []) as Array<Record<string, unknown>>;
}

export async function previewReferral(
  ctx: ActionContext,
  input: SolicitationTargetInput & ReferralInput,
): Promise<
  | { ok: true; target: EncounterTarget; referral: ReferralInput; referralState: string; preview: string }
  | { ok: false; result: ActionResult }
> {
  if (!(await canWrite(ctx))) {
    return { ok: false, result: { status: 'forbidden', message: 'Sem permissão para incluir encaminhamento.' } };
  }
  const resolved = await resolveOpenEncounterForSolicitation(ctx, input);
  if (!resolved.ok) return resolved;
  const referral = normalizeReferral(input);
  if (!referral.specialty || !referral.referral_reason) {
    return {
      ok: false,
      result: { status: 'validation_error', message: 'Informe a especialidade e o motivo do encaminhamento.', petName: resolved.target.petName },
    };
  }
  let current: Array<Record<string, unknown>>;
  try {
    current = await loadEncounterReferrals(ctx, resolved.target);
  } catch {
    return { ok: false, result: { status: 'temporarily_unavailable', message: 'Não consegui ler os encaminhamentos agora.', petName: resolved.target.petName } };
  }
  const duplicate = current.some(
    (row) =>
      row.status !== 'cancelled' &&
      fold(String(row.specialty ?? '')) === fold(referral.specialty) &&
      fold(String(row.referral_reason ?? '')) === fold(referral.referral_reason),
  );
  if (duplicate) {
    return {
      ok: false,
      result: {
        status: 'already_applied',
        message: `Já existe encaminhamento para ${referral.specialty} com esse motivo neste atendimento.`,
        petName: resolved.target.petName,
      },
    };
  }
  const bits = [`${referral.specialty}`, `motivo: ${referral.referral_reason}`];
  if (referral.specialist_name) bits.push(`especialista: ${referral.specialist_name}`);
  if (referral.priority === 'urgent') bits.push('urgente');
  if (referral.clinical_summary) bits.push(referral.clinical_summary);
  if (referral.notes) bits.push(referral.notes);
  return {
    ok: true,
    target: resolved.target,
    referral,
    referralState: current.map((row) => `${row.id}:${row.status}:${row.updated_at}`).sort().join('|'),
    preview: `${resolved.target.petName}: incluir encaminhamento\n- ${bits.join(', ')}\nO encaminhamento fica no atendimento. O PDF e o link validável só são emitidos pelo veterinário no Hub.`,
  };
}

export async function applyReferral(
  ctx: ActionContext,
  frozen: { encounterId: string; petName: string; referral: ReferralInput; referralState: string },
): Promise<ActionResult> {
  const preview = await previewReferral(ctx, { encounter_id: frozen.encounterId, ...frozen.referral });
  if (!preview.ok) return preview.result;
  if (preview.referralState !== frozen.referralState) {
    return { status: 'resource_conflict', message: 'Os encaminhamentos mudaram depois da preparação. Prepare de novo.', petName: frozen.petName };
  }
  const target = preview.target;
  const referral = preview.referral;
  const staffId = await actorStaff(ctx, target);
  const { data, error } = await supabaseAdmin
    .from('hub_clinical_specialist_referrals')
    .insert({
      clinic_id: ctx.clinicId,
      pet_id: target.petId,
      hub_encounter_id: target.encounterId,
      hub_case_id: target.caseId,
      guardian_id: target.guardianId,
      requested_by: staffId,
      specialty: referral.specialty,
      specialist_name: referral.specialist_name ?? null,
      specialist_contact: referral.specialist_contact ?? null,
      referral_reason: referral.referral_reason,
      clinical_summary: referral.clinical_summary ?? null,
      priority: referral.priority,
      notes: referral.notes ?? null,
      metadata: { source: 'chatgpt' },
      status: 'active',
    })
    .select('id')
    .single();
  if (error || !data) {
    return { status: 'temporarily_unavailable', message: 'Não consegui incluir o encaminhamento agora.', petName: target.petName };
  }
  const id = String((data as { id: string }).id);
  void recordTimelineEvent({
    clinic_id: ctx.clinicId,
    pet_id: target.petId,
    hub_case_id: target.caseId,
    hub_encounter_id: target.encounterId,
    event_type: 'specialist_referral_requested',
    ref_type: 'specialist_referral',
    ref_id: id,
    title: `Encaminhamento pelo assistente: ${referral.specialty}`,
    body: referral.referral_reason,
    created_by: staffId,
  });
  return {
    status: 'executed',
    message: `${target.petName}: encaminhamento para ${referral.specialty} incluído. O documento ainda não foi emitido; o veterinário emite o PDF no Hub.`,
    petName: target.petName,
    encounterId: target.encounterId,
    data: { referral_id: id, issued: false },
  };
}

export async function listEncounterSolicitations(
  ctx: ActionContext,
  input: SolicitationTargetInput,
): Promise<ActionResult> {
  const resolved = await resolveOpenEncounterForSolicitation(ctx, input);
  if (!resolved.ok) return resolved.result;
  const target = resolved.target;
  const prescriptionList = [];
  let exams: Array<Record<string, unknown>>;
  let referrals: Array<Record<string, unknown>>;
  try {
    const prescriptions = await loadEncounterPrescriptions(ctx, target);
    for (const rx of prescriptions) {
      if (rx.status === 'cancelled') continue;
      const items = await loadPrescriptionItems(rx.id);
      prescriptionList.push({
        prescription_id: rx.id,
        status: rx.status,
        issued: rx.status === 'issued',
        items: items.map((item) => ({
          medication_name: item.medication_name,
          concentration: item.concentration ?? item.dosage ?? null,
          use_route: item.use_route ?? null,
          posology: item.posology ?? item.frequency ?? null,
          duration: item.duration ?? null,
        })),
      });
    }
    exams = (await loadEncounterExams(ctx, target))
      .filter((row) => row.status !== 'cancelled')
      .map((row) => ({
        exam_id: row.id,
        exam_type: row.exam_type,
        lab_kind: row.lab_kind,
        status: row.status,
        issued: row.document_status === 'issued',
      }));
    referrals = (await loadEncounterReferrals(ctx, target))
      .filter((row) => row.status !== 'cancelled')
      .map((row) => ({
        referral_id: row.id,
        specialty: row.specialty,
        referral_reason: text(row.referral_reason),
        status: row.status,
        issued: row.status === 'issued',
      }));
  } catch {
    return {
      status: 'temporarily_unavailable',
      message: 'Não consegui ler as solicitações deste atendimento agora.',
      petName: target.petName,
    };
  }
  const parts = [
    `${target.petName}: ${prescriptionList.reduce((n, rx) => n + rx.items.length, 0)} item(ns) de receita`,
    `${exams.length} exame(s) solicitado(s)`,
    `${referrals.length} encaminhamento(s)`,
  ];
  return {
    status: 'executed',
    message: `${parts.join(', ')}.`,
    petName: target.petName,
    encounterId: target.encounterId,
    data: {
      encounter_id: target.encounterId,
      prescriptions: prescriptionList,
      exams,
      referrals,
    },
  };
}
