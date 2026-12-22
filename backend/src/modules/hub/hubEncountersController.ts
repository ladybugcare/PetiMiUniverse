import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import {
  resolveOrCreateClinicalCase,
  CaseSelectionRequiredError,
  CaseReopenRequiredError,
  maybePromoteGenericCaseTitle,
} from './hubClinicalCasesController';
import { recordTimelineEvent } from './hubClinicalTimelineController';
import {
  syncOpenComandasAfterEncounterCompleted,
  financialAdjustmentFlagsForEncounters,
  financialAdjustmentFlagsForAppointments,
} from './hubComandasController';
import { handleComandaAfterOperationalCancel } from './hubComandaOperationalCancel';
import { reversePreventiveRecordsForEncounter } from './hubPreventiveReversal';
import { fetchHubPetsMapByIds, resolvePrimaryPetIdsByGuardians } from './hubDayBoardPets';
import {
  attachEncounterToAppointmentSurgery,
  listOperationalSurgeriesForDayBoard,
  type DayBoardSurgeryRow,
} from './hubSurgeryFromAppointment';
import {
  careLocationBodyFields,
  careLocationKindSchema,
  loadPartnerClinicMap,
  resolveCareLocation,
} from './hubCareLocation';
import { setLinkedAppointmentStatus } from './hubClinicalAppointmentMirror';
import {
  findOpenClinicalPresenceForPet,
  openClinicalPresenceConflictPayload,
  PET_OPEN_CLINICAL_CODE,
  PET_OPEN_CLINICAL_MSG,
} from './hubClinicalOpenPresence';
import { isOpenPresenceUniqueViolation } from './hubOpenPresenceUnique';
import { hasMinimumClinicalContent } from './hubEncounterClinicalContent';
import { findEncounterCancelBlockReason, describeOpenClinicalPresence } from './hubClinicalOpenPresence';
import { dayBoardAssignedOrUnclaimedStaffOrFilter } from './hubDayBoardStaffFilter';
import { resolveStaffIdForUser } from './hubStaffResolve';
import { writeClinicalEncounter } from './clinical/encounterClinicalWriteService';
import type { ClinicalOperation } from './clinical/clinicalOperations';

/** Grava um snapshot versionado do documento clínico em hub_clinical_document_versions. */
async function saveEncounterSnapshot(opts: {
  clinic_id: string;
  encounter_id: string;
  document: Record<string, unknown>;
  changed_by?: string | null;
  change_reason?: string | null;
}): Promise<void> {
  const { data: latest } = await supabaseAdmin
    .from('hub_clinical_document_versions')
    .select('version_no')
    .eq('entity_id', opts.encounter_id)
    .order('version_no', { ascending: false })
    .limit(1)
    .maybeSingle();

  const nextVersion = latest ? (latest.version_no as number) + 1 : 1;

  await supabaseAdmin.from('hub_clinical_document_versions').insert({
    clinic_id: opts.clinic_id,
    entity_type: 'encounter',
    entity_id: opts.encounter_id,
    version_no: nextVersion,
    document: opts.document,
    changed_by: opts.changed_by ?? null,
    change_reason: opts.change_reason ?? null,
  });
}

const uuidStr = z.string().uuid();
const encounterStatusSchema = z.enum(['waiting', 'in_progress', 'completed', 'cancelled']);

const jsonObject = z.record(z.string(), z.unknown()).optional();

const anamnesisSchema = z
  .object({
    chief_complaint_detail: z.string().optional(),
    history: z.string().optional(),
    diet: z.string().optional(),
    diet_types: z.array(z.string()).optional(),
    behavior: z.string().optional(),
    behavior_today: z.array(z.string()).optional(),
    medications: z.string().optional(),
    pain: z.string().optional(),
    pain_notes: z.string().optional(),
  })
  .passthrough()
  .optional();

const physicalExamSchema = z
  .object({
    weight_kg: z.union([z.number(), z.string()]).optional().nullable(),
    temperature_c: z.union([z.number(), z.string()]).optional().nullable(),
    heart_rate: z.union([z.number(), z.string()]).optional().nullable(),
    respiratory_rate: z.union([z.number(), z.string()]).optional().nullable(),
    crt: z.string().optional().nullable(),
    hydration: z.string().optional().nullable(),
    mucosa: z.string().optional().nullable(),
    pain: z.string().optional().nullable(),
    lymph_nodes: z.string().optional().nullable(),
    general_state: z.string().optional().nullable(),
    notes: z.string().optional().nullable(),
  })
  .passthrough()
  .optional();

const diagnosisSchema = z
  .object({
    suspicions: z.string().optional().nullable(),
    conclusion: z.string().optional().nullable(),
    cid_code: z.string().optional().nullable(),
  })
  .passthrough()
  .optional();

const OPERATIONAL_CLINICAL_SERVICE_GROUPS = ['clinica', 'internacao', 'cirurgia'] as const;

async function fetchPrimaryGuardianIdForPet(petId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_pet_guardians')
    .select('guardian_id')
    .eq('pet_id', petId)
    .eq('role', 'primary')
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  return (data as { guardian_id: string }).guardian_id ?? null;
}

async function guardianInClinic(clinicId: string, guardianId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('hub_guardians')
    .select('id')
    .eq('id', guardianId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error || !data) return false;
  return true;
}

/** Tutor vinculado ao pet (papel primário ou secundário). */
async function guardianLinkedToPet(petId: string, guardianId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('hub_pet_guardians')
    .select('id')
    .eq('pet_id', petId)
    .eq('guardian_id', guardianId)
    .limit(1)
    .maybeSingle();
  if (error || !data) return false;
  return true;
}

const dayBoardQuerySchema = z
  .object({
    clinic_id: uuidStr,
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    unit_id: uuidStr.optional(),
    care_location_kind: careLocationKindSchema.optional(),
    hub_partner_clinic_id: uuidStr.optional(),
    status: encounterStatusSchema.optional(),
    hub_staff_member_id: z.string().optional(),
  })
  .refine((d) => (d.from && d.to) || d.date, { message: 'Informe date ou from e to' });

const encounterTypeSchema = z.enum(['consultation', 'return', 'emergency', 'procedure']);

const createEncounterSchema = z
  .object({
    clinic_id: uuidStr,
    unit_id: uuidStr.optional().nullable(),
    // Para emergência, pet_id é opcional (pode ser identificado depois).
    // Para demais tipos permanece obrigatório (validado pelo refine abaixo).
    pet_id: uuidStr.optional().nullable(),
    guardian_id: uuidStr.optional().nullable(),
    hub_appointment_id: uuidStr.optional().nullable(),
    hub_staff_member_id: uuidStr.optional().nullable(),
    /**
     * Sem `hub_appointment_id`, o serviço nas áreas Clínica / Internação / Cirurgia é obrigatório.
     * Com slot prévio, o serviço já veio da agenda.
     */
    hub_service_type_id: uuidStr.optional().nullable(),
    /**
     * @deprecated Espelho na agenda é o padrão quando não há `hub_appointment_id`.
     * Aceito por compatibilidade; `false` é ignorado (sempre espelha).
     */
    link_agenda_slot: z.boolean().optional(),
    chief_complaint: z.string().trim().max(4000).optional().nullable(),
    summary_notes: z.string().trim().max(8000).optional().nullable(),
    // Caso clínico: enviar hub_case_id para associar a caso existente,
    // create_new_case=true para forçar caso novo, ou omitir para auto-caso.
    hub_case_id: uuidStr.optional().nullable(),
    create_new_case: z.boolean().optional(),
    new_case_title: z.string().trim().max(500).optional().nullable(),
    reopen_reason: z.string().trim().min(8).max(1000).optional().nullable(),
    encounter_type: encounterTypeSchema.optional().default('consultation'),
    /** Confirmação explícita para abrir segundo atendimento/encaixe do mesmo pet. */
    allow_duplicate_open: z.boolean().optional(),
    ...careLocationBodyFields,
  })
  .strict()
  .refine((d) => d.encounter_type === 'emergency' || !!d.pet_id, {
    message: 'pet_id é obrigatório para atendimentos não-emergência',
    path: ['pet_id'],
  });

const checkInClinicalWalkInSchema = z
  .object({
    clinic_id: uuidStr,
    unit_id: uuidStr.optional().nullable(),
    pet_id: uuidStr.optional().nullable(),
    guardian_id: uuidStr.optional().nullable(),
    hub_staff_member_id: uuidStr.optional().nullable(),
    hub_service_type_id: uuidStr,
    chief_complaint: z.string().trim().max(4000).optional().nullable(),
    encounter_type: z.enum(['consultation', 'emergency']).optional().default('consultation'),
    /** Confirmação explícita para segundo encaixe do mesmo pet. */
    allow_duplicate_open: z.boolean().optional(),
    ...careLocationBodyFields,
  })
  .strict()
  .refine((d) => d.encounter_type === 'emergency' || !!d.pet_id, {
    message: 'pet_id é obrigatório para atendimentos não-emergência',
    path: ['pet_id'],
  });

const operationalPhaseSchema = z.union([z.enum(['awaiting_exams', 'exams_returned']), z.null()]);

const patchEncounterSchema = z
  .object({
    clinic_id: uuidStr,
    status: encounterStatusSchema.optional(),
    chief_complaint: z.string().trim().max(4000).optional().nullable(),
    summary_notes: z.string().trim().max(8000).optional().nullable(),
    anamnesis: anamnesisSchema,
    physical_exam: physicalExamSchema,
    diagnosis: diagnosisSchema,
    hub_staff_member_id: uuidStr.optional().nullable(),
    guardian_id: uuidStr.optional().nullable(),
    // Campos de identificação posterior (urgência sem pet/tutor).
    pet_id: uuidStr.optional().nullable(),
    hub_case_id: uuidStr.optional().nullable(),
    operational_phase: operationalPhaseSchema.optional(),
    ...careLocationBodyFields,
    unit_id: uuidStr.optional().nullable(),
    clinical_outcome: z.enum(['death']).optional().nullable(),
    pet_death: z
      .object({
        deceased_at: z.string().datetime({ offset: true }).optional(),
        death_type: z.enum(['euthanasia', 'natural', 'accidental', 'other', 'unknown']),
        death_cause: z.string().trim().max(2000).optional().nullable(),
        death_notes: z.string().trim().max(4000).optional().nullable(),
        archive: z.boolean().optional().default(false),
      })
      .optional(),
    expected_revision: z.number().int().nonnegative().optional(),
    clinical_ops: z
      .array(
        z.object({
          op: z.enum(['append', 'replace', 'clear', 'add', 'remove']),
          path: z.string().min(1),
          value: z.unknown().optional(),
        }),
      )
      .optional(),
  })
  .strict();

const amendEncounterSchema = z
  .object({
    clinic_id: uuidStr,
    change_reason: z.string().trim().min(1).max(1000),
    changed_by: uuidStr.optional().nullable(),
    chief_complaint: z.string().trim().max(4000).optional().nullable(),
    summary_notes: z.string().trim().max(8000).optional().nullable(),
    anamnesis: anamnesisSchema,
    physical_exam: physicalExamSchema,
    diagnosis: diagnosisSchema,
    hub_staff_member_id: uuidStr.optional().nullable(),
    expected_revision: z.number().int().nonnegative().optional(),
    clinical_ops: z
      .array(
        z.object({
          op: z.enum(['append', 'replace', 'clear', 'add', 'remove']),
          path: z.string().min(1),
          value: z.unknown().optional(),
        }),
      )
      .optional(),
  })
  .strict();

const ENCOUNTER_SELECT = `
  id, clinic_id, unit_id, pet_id, guardian_id, hub_appointment_id, hub_staff_member_id,
  hub_case_id, encounter_type, care_location_kind, hub_partner_clinic_id,
  status, operational_phase, clinical_outcome, chief_complaint, summary_notes, anamnesis, physical_exam, diagnosis,
  clinical_revision, clinical_updated_by, clinical_updated_source,
  started_at, completed_at, created_at, updated_at
`;

async function getOperationalClinicalServiceTypeIds(clinicId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from('hub_service_types')
    .select('id')
    .eq('clinic_id', clinicId)
    .in('service_group', [...OPERATIONAL_CLINICAL_SERVICE_GROUPS])
    .is('deleted_at', null);
  if (error) throw error;
  return (data ?? []).map((r: { id: string }) => r.id);
}

/** Serviço da clínica, na mesma matriz operacional do painel de atendimentos. */
async function assertOperationalClinicalServiceType(clinicId: string, serviceTypeId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from('hub_service_types')
    .select('id, service_group')
    .eq('id', serviceTypeId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  if (!data) return false;
  const g = String((data as { service_group: string }).service_group || '');
  return (OPERATIONAL_CLINICAL_SERVICE_GROUPS as readonly string[]).includes(g);
}

type ClinicalAgendaKind = 'clinical_walk_in' | 'clinical_emergency';

/** Cria agendamento «encaixe» na agenda principal e retorna o id (com linha em hub_appointment_services). */
async function createClinicalAgendaAppointment(params: {
  clinic_id: string;
  unit_id: string | null;
  pet_id: string | null;
  guardian_id: string | null;
  hub_staff_member_id: string | null;
  hub_service_type_id: string;
  chief_complaint: string | null;
  appointment_kind: ClinicalAgendaKind;
  status?: 'checked_in' | 'in_progress';
  care_location_kind?: 'own_unit' | 'partner_clinic';
  hub_partner_clinic_id?: string | null;
}): Promise<string> {
  const { data: st, error: stErr } = await supabaseAdmin
    .from('hub_service_types')
    .select('id, name, default_duration_minutes, sale_amount, cost_amount')
    .eq('id', params.hub_service_type_id)
    .eq('clinic_id', params.clinic_id)
    .is('deleted_at', null)
    .maybeSingle();
  if (stErr || !st) {
    throw new Error('Tipo de serviço não encontrado para o encaixe na agenda.');
  }
  const rawDur = (st as { default_duration_minutes?: number | null }).default_duration_minutes;
  const durMin = Math.min(480, Math.max(15, typeof rawDur === 'number' && rawDur > 0 ? rawDur : 30));
  const start = new Date();
  const end = new Date(start.getTime() + durMin * 60_000);
  const cc = params.chief_complaint?.trim() ?? '';
  const title =
    cc.length > 0 ? cc.slice(0, 240) : String((st as { name?: string }).name || 'Atendimento clínico');
  const catalogSale = Number((st as { sale_amount?: number | null }).sale_amount ?? 0);
  const catalogCost = Number((st as { cost_amount?: number | null }).cost_amount ?? 0);

  const insertAppt: Record<string, unknown> = {
    clinic_id: params.clinic_id,
    unit_id: params.unit_id,
    care_location_kind: params.care_location_kind ?? 'own_unit',
    hub_partner_clinic_id: params.hub_partner_clinic_id ?? null,
    hub_service_type_id: params.hub_service_type_id,
    hub_staff_member_id: params.hub_staff_member_id,
    pet_id: params.pet_id,
    guardian_id: params.guardian_id,
    starts_at: start.toISOString(),
    ends_at: end.toISOString(),
    status: params.status ?? 'in_progress',
    resource_label: null,
    notes: cc.length > 0 ? cc : null,
    appointment_kind: params.appointment_kind,
    title,
    description: null,
    financial_notes: null,
    series_id: null,
    series_occurrence_date: null,
    pricing_porte_tier: null,
    pricing_coat_type: null,
  };

  const { data: apptRow, error: apptErr } = await supabaseAdmin
    .from('hub_appointments')
    .insert(insertAppt)
    .select('id')
    .single();
  if (apptErr || !apptRow) {
    if (apptErr && isOpenPresenceUniqueViolation(apptErr) && params.pet_id) {
      const open = await findOpenClinicalPresenceForPet({
        clinicId: params.clinic_id,
        petId: params.pet_id,
      });
      if (open) {
        const err = new Error(PET_OPEN_CLINICAL_MSG) as Error & {
          status?: number;
          payload?: Awaited<ReturnType<typeof openClinicalPresenceConflictPayload>>;
        };
        err.status = 409;
        err.payload = await openClinicalPresenceConflictPayload(params.clinic_id, open);
        throw err;
      }
      const err = new Error(PET_OPEN_CLINICAL_MSG) as Error & { status?: number; code?: string };
      err.status = 409;
      err.code = PET_OPEN_CLINICAL_CODE;
      throw err;
    }
    throw new Error(apptErr?.message || 'Não foi possível criar o registro na agenda.');
  }
  const apptId = (apptRow as { id: string }).id;

  const { error: svcErr } = await supabaseAdmin.from('hub_appointment_services').insert({
    appointment_id: apptId,
    hub_service_type_id: params.hub_service_type_id,
    duration_minutes: durMin,
    order_index: 0,
    sale_amount_applied: catalogSale,
    cost_amount_applied: catalogCost,
    pricing_source: 'catalog',
  });
  if (svcErr) {
    await supabaseAdmin.from('hub_appointments').delete().eq('id', apptId);
    throw new Error(svcErr.message);
  }

  return apptId;
}

/** Fallback quando o cliente envia só `date` (YYYY-MM-DD) — dia civil em America/Sao_Paulo. */
function dayBoundsFromYmdSaoPaulo(dateYmd: string): { from: string; to: string } {
  const from = new Date(`${dateYmd}T00:00:00-03:00`);
  const to = new Date(`${dateYmd}T23:59:59.999-03:00`);
  return { from: from.toISOString(), to: to.toISOString() };
}

function resolveDayBoardRange(query: {
  date?: string;
  from?: string;
  to?: string;
}): { from: string; to: string; dateYmd: string } {
  if (query.from && query.to) {
    const dateYmd = query.date ?? query.from.slice(0, 10);
    return { from: query.from, to: query.to, dateYmd };
  }
  const dateYmd = query.date!;
  const bounds = dayBoundsFromYmdSaoPaulo(dateYmd);
  return { ...bounds, dateYmd };
}

function appointmentMatchesClinicalTypes(
  appt: Record<string, unknown>,
  clinicalTypeIds: Set<string>,
  lineTypeIdsByAppt: Map<string, string[]>,
): boolean {
  const primary = appt.hub_service_type_id as string | null;
  if (primary && clinicalTypeIds.has(primary)) return true;
  const lines = lineTypeIdsByAppt.get(appt.id as string) ?? [];
  return lines.some((id) => clinicalTypeIds.has(id));
}

async function enrichEncounter(row: Record<string, unknown>) {
  const petId = (row.pet_id as string | null | undefined) ?? null;
  const guId = row.guardian_id as string | null;
  const staffId = row.hub_staff_member_id as string | null;
  const apptId = row.hub_appointment_id as string | null;
  const caseId = row.hub_case_id as string | null;

  const [petRes, guRes, staffRes, apptRes, caseRes] = await Promise.all([
    petId
      ? supabaseAdmin
          .from('hub_pets')
          .select(
            'id, name, species, breed, size_tier, birth_date, coat_type, behavior_tags, neutered, avatar_url, external_microchip',
          )
          .eq('id', petId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    guId
      ? supabaseAdmin
          .from('hub_guardians')
          .select('id, full_name, phone, email, tax_id, client_kind')
          .eq('id', guId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    staffId
      ? supabaseAdmin.from('hub_staff_members').select('id, full_name').eq('id', staffId).maybeSingle()
      : Promise.resolve({ data: null }),
    apptId
      ? supabaseAdmin
          .from('hub_appointments')
          .select('id, starts_at, ends_at, status, hub_service_type_id, title, appointment_kind')
          .eq('id', apptId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    caseId
      ? supabaseAdmin
          .from('hub_clinical_cases')
          .select('id, title, status, opened_at, closed_at')
          .eq('id', caseId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  let serviceType = null;
  const appt = apptRes.data as Record<string, unknown> | null;
  const serviceTypeIdToLoad = (appt?.hub_service_type_id as string | null | undefined) || null;
  if (serviceTypeIdToLoad) {
    const { data: st } = await supabaseAdmin
      .from('hub_service_types')
      .select('id, name, service_group')
      .eq('id', serviceTypeIdToLoad)
      .maybeSingle();
    serviceType = st;
  }

  const clinicId = row.clinic_id as string;
  const encId = row.id as string;
  const partnerId = row.hub_partner_clinic_id as string | null;
  const adj = clinicId
    ? (await financialAdjustmentFlagsForEncounters(clinicId, [encId])).get(encId)
    : undefined;

  let partnerClinic: { id: string; name: string } | null = null;
  if (clinicId && partnerId) {
    const map = await loadPartnerClinicMap(clinicId, [partnerId]);
    partnerClinic = map.get(partnerId) ?? null;
  }

  return {
    ...row,
    pet: petRes.data,
    guardian: guRes.data,
    staff_member: staffRes.data,
    appointment: appt,
    service_type: serviceType,
    case: caseRes.data,
    partner_clinic: partnerClinic,
    financial_adjustment_pending: adj?.financial_adjustment_pending ?? false,
    comanda_id: adj?.comanda_id ?? null,
  };
}

async function enrichEncounters(rows: Record<string, unknown>[]) {
  if (!rows.length) return [];

  const clinicId = String(rows[0]?.clinic_id || '');
  const petIds = [...new Set(rows.map((r) => r.pet_id).filter(Boolean))] as string[];
  const guIds = [...new Set(rows.map((r) => r.guardian_id).filter(Boolean))] as string[];
  const staffIds = [...new Set(rows.map((r) => r.hub_staff_member_id).filter(Boolean))] as string[];
  const apptIds = [...new Set(rows.map((r) => r.hub_appointment_id).filter(Boolean))] as string[];
  const caseIds = [...new Set(rows.map((r) => r.hub_case_id).filter(Boolean))] as string[];
  const partnerIds = [...new Set(rows.map((r) => r.hub_partner_clinic_id).filter(Boolean))] as string[];
  const encIds = rows.map((r) => r.id as string).filter(Boolean);

  const [petsRes, gusRes, staffRes, apptsRes, casesRes, adjMap, partnerMap] = await Promise.all([
    petIds.length
      ? supabaseAdmin
          .from('hub_pets')
          .select('id, name, species, breed, size_tier, birth_date, coat_type, behavior_tags, neutered, avatar_url')
          .in('id', petIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    guIds.length
      ? supabaseAdmin.from('hub_guardians').select('id, full_name').in('id', guIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    staffIds.length
      ? supabaseAdmin.from('hub_staff_members').select('id, full_name').in('id', staffIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    apptIds.length
      ? supabaseAdmin
          .from('hub_appointments')
          .select('id, starts_at, ends_at, status, hub_service_type_id, title, appointment_kind')
          .in('id', apptIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    caseIds.length
      ? supabaseAdmin
          .from('hub_clinical_cases')
          .select('id, title, status, opened_at, closed_at')
          .in('id', caseIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    clinicId && encIds.length
      ? financialAdjustmentFlagsForEncounters(clinicId, encIds)
      : Promise.resolve(new Map()),
    clinicId && partnerIds.length
      ? loadPartnerClinicMap(clinicId, partnerIds)
      : Promise.resolve(new Map<string, { id: string; name: string }>()),
  ]);

  const petMap = new Map((petsRes.data ?? []).map((p) => [p.id as string, p]));
  const guMap = new Map((gusRes.data ?? []).map((g) => [g.id as string, g]));
  const staffMap = new Map((staffRes.data ?? []).map((s) => [s.id as string, s]));
  const apptMap = new Map(
    (apptsRes.data ?? []).map((a) => [a.id as string, a as Record<string, unknown>]),
  );
  const caseMap = new Map((casesRes.data ?? []).map((c) => [c.id as string, c]));

  const serviceTypeIds = [
    ...new Set(
      [...apptMap.values()]
        .map((a) => a.hub_service_type_id as string | null | undefined)
        .filter(Boolean),
    ),
  ] as string[];
  const serviceTypeMap = new Map<string, { id: string; name: string; service_group: string }>();
  if (serviceTypeIds.length) {
    const { data: sts } = await supabaseAdmin
      .from('hub_service_types')
      .select('id, name, service_group')
      .in('id', serviceTypeIds);
    for (const st of sts ?? []) {
      serviceTypeMap.set(st.id as string, st as { id: string; name: string; service_group: string });
    }
  }

  return rows.map((row) => {
    const appt = row.hub_appointment_id
      ? apptMap.get(row.hub_appointment_id as string) ?? null
      : null;
    const serviceTypeId = (appt?.hub_service_type_id as string | null | undefined) || null;
    const adj = adjMap.get(row.id as string);
    const partnerId = row.hub_partner_clinic_id as string | null;
    return {
      ...row,
      pet: row.pet_id ? petMap.get(row.pet_id as string) ?? null : null,
      guardian: row.guardian_id ? guMap.get(row.guardian_id as string) ?? null : null,
      staff_member: row.hub_staff_member_id
        ? staffMap.get(row.hub_staff_member_id as string) ?? null
        : null,
      appointment: appt,
      service_type: serviceTypeId ? serviceTypeMap.get(serviceTypeId) ?? null : null,
      case: row.hub_case_id ? caseMap.get(row.hub_case_id as string) ?? null : null,
      partner_clinic: partnerId ? partnerMap.get(partnerId) ?? null : null,
      financial_adjustment_pending: adj?.financial_adjustment_pending ?? false,
      comanda_id: adj?.comanda_id ?? null,
    };
  });
}

async function assertPetInClinic(clinicId: string, petId: string): Promise<boolean> {
  const { assertPetEligibleForNewOp } = await import('./hubTenantAsserts');
  return assertPetEligibleForNewOp(clinicId, petId);
}


/**
 * Resolve a identidade faturável do atendimento: (guardian_id + pet_id) diretos no encounter
 * OU derivados do caso clínico vinculado (pet_id do caso + tutor principal ou snapshot).
 * Retorna null quando a identidade não puder ser resolvida.
 */
async function resolveBillingIdentity(enc: {
  pet_id: string | null;
  guardian_id: string | null;
  hub_case_id: string | null;
  clinic_id: string;
}): Promise<{ pet_id: string; guardian_id: string } | null> {
  if (enc.guardian_id && enc.pet_id) {
    return { guardian_id: enc.guardian_id, pet_id: enc.pet_id };
  }
  if (!enc.hub_case_id) return null;

  const { data: caseRow } = await supabaseAdmin
    .from('hub_clinical_cases')
    .select('id, pet_id, guardian_id_snapshot')
    .eq('id', enc.hub_case_id)
    .eq('clinic_id', enc.clinic_id)
    .is('deleted_at', null)
    .maybeSingle();
  if (!caseRow) return null;

  const casePetId = (caseRow as { pet_id: string | null }).pet_id;
  if (!casePetId) return null;

  const effectivePetId = enc.pet_id ?? casePetId;
  let effectiveGuardianId = enc.guardian_id ?? (caseRow as { guardian_id_snapshot: string | null }).guardian_id_snapshot;

  if (!effectiveGuardianId) {
    effectiveGuardianId = await fetchPrimaryGuardianIdForPet(effectivePetId);
  }
  if (!effectiveGuardianId) return null;

  return { pet_id: effectivePetId, guardian_id: effectiveGuardianId };
}

/** GET /encounters/day-board — fila do dia (agenda clínica + atendimentos avulsos). */
export const getHubEncountersDayBoard = async (req: Request, res: Response) => {
  try {
    const parsed = dayBoardQuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const { clinic_id, unit_id, care_location_kind, hub_partner_clinic_id, status, hub_staff_member_id } = parsed.data;
    const { from, to, dateYmd } = resolveDayBoardRange(parsed.data);

    const clinicalTypeIds = await getOperationalClinicalServiceTypeIds(clinic_id);
    const clinicalTypeSet = new Set(clinicalTypeIds);
    const clinicalTypesConfigured = clinicalTypeIds.length > 0;

    if (!clinicalTypesConfigured) {
      return res.json({
        items: [],
        date: dateYmd,
        clinic_id,
        clinical_types_configured: false,
      });
    }

    let apptQ = supabaseAdmin
      .from('hub_appointments')
      .select(
        'id, clinic_id, unit_id, pet_id, guardian_id, hub_staff_member_id, starts_at, ends_at, status, title, notes, appointment_kind, hub_service_type_id, care_location_kind, hub_partner_clinic_id',
      )
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .neq('status', 'cancelled')
      .lt('starts_at', to)
      .gt('ends_at', from)
      .order('starts_at', { ascending: true });

    if (unit_id) {
      // Inclui parceiras sem unit_id ou com a mesma unidade de origem.
      apptQ = apptQ.or(`unit_id.eq.${unit_id},care_location_kind.eq.partner_clinic`);
    }
    if (care_location_kind) apptQ = apptQ.eq('care_location_kind', care_location_kind);
    if (hub_partner_clinic_id) apptQ = apptQ.eq('hub_partner_clinic_id', hub_partner_clinic_id);
    if (hub_staff_member_id === '__na__') apptQ = apptQ.is('hub_staff_member_id', null);
    else if (hub_staff_member_id) {
      // Sem responsável = fila compartilhada (aparece para qualquer vet).
      apptQ = apptQ.or(dayBoardAssignedOrUnclaimedStaffOrFilter(hub_staff_member_id));
    }

    let encQ = supabaseAdmin
      .from('hub_encounters')
      .select(ENCOUNTER_SELECT)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .gte('started_at', from)
      .lte('started_at', to)
      .order('started_at', { ascending: true });

    if (unit_id) {
      encQ = encQ.or(`unit_id.eq.${unit_id},care_location_kind.eq.partner_clinic`);
    }
    if (care_location_kind) encQ = encQ.eq('care_location_kind', care_location_kind);
    if (hub_partner_clinic_id) encQ = encQ.eq('hub_partner_clinic_id', hub_partner_clinic_id);
    if (status) encQ = encQ.eq('status', status);
    if (hub_staff_member_id === '__na__') encQ = encQ.is('hub_staff_member_id', null);
    else if (hub_staff_member_id) {
      encQ = encQ.or(dayBoardAssignedOrUnclaimedStaffOrFilter(hub_staff_member_id));
    }

    const [{ data: appointmentsRaw, error: apptErr }, { data: encountersRaw, error: encErr }] = await Promise.all([
      apptQ,
      encQ,
    ]);
    if (apptErr) return res.status(500).json({ error: apptErr.message });
    if (encErr) return res.status(500).json({ error: encErr.message });

    const apptRowsRaw = (appointmentsRaw ?? []) as Record<string, unknown>[];
    const apptIdsAll = apptRowsRaw.map((a) => a.id as string);

    const lineTypeIdsByAppt = new Map<string, string[]>();
    if (apptIdsAll.length > 0) {
      const { data: lineRows, error: lineErr } = await supabaseAdmin
        .from('hub_appointment_services')
        .select('appointment_id, hub_service_type_id')
        .in('appointment_id', apptIdsAll);
      if (lineErr) return res.status(500).json({ error: lineErr.message });
      for (const row of lineRows ?? []) {
        const aid = (row as { appointment_id: string }).appointment_id;
        const stid = (row as { hub_service_type_id: string }).hub_service_type_id;
        const list = lineTypeIdsByAppt.get(aid) ?? [];
        list.push(stid);
        lineTypeIdsByAppt.set(aid, list);
      }
    }

    const appointments = apptRowsRaw.filter((a) =>
      appointmentMatchesClinicalTypes(a, clinicalTypeSet, lineTypeIdsByAppt),
    );
    const clinicalApptIds = new Set(appointments.map((a) => a.id as string));

    const encounters = ((encountersRaw ?? []) as Record<string, unknown>[]).filter((e) => {
      const aid = e.hub_appointment_id as string | null;
      if (!aid) return true;
      return clinicalApptIds.has(aid);
    });

    const encByAppt = new Map<string, Record<string, unknown>>();
    for (const e of (encounters ?? []) as Record<string, unknown>[]) {
      const aid = e.hub_appointment_id as string | null;
      if (aid) encByAppt.set(aid, e);
    }

    const apptIds = ((appointments ?? []) as Record<string, unknown>[]).map((a) => a.id as string);
    const stMap = new Map<string, Record<string, unknown>>();
    if (apptIds.length) {
      const stIds = [
        ...new Set(
          ((appointments ?? []) as Record<string, unknown>[])
            .map((a) => a.hub_service_type_id as string)
            .filter(Boolean),
        ),
      ];
      if (stIds.length) {
        const { data: sts } = await supabaseAdmin
          .from('hub_service_types')
          .select('id, name, service_group')
          .in('id', stIds);
        for (const st of sts ?? []) stMap.set((st as { id: string }).id, st as Record<string, unknown>);
      }
    }

    const petIds = new Set<string>();
    const guIds = new Set<string>();
    const staffIds = new Set<string>();
    for (const a of (appointments ?? []) as Record<string, unknown>[]) {
      if (a.pet_id) petIds.add(a.pet_id as string);
      if (a.guardian_id) guIds.add(a.guardian_id as string);
      if (a.hub_staff_member_id) staffIds.add(a.hub_staff_member_id as string);
    }
    for (const e of (encounters ?? []) as Record<string, unknown>[]) {
      if (e.pet_id) petIds.add(e.pet_id as string);
      if (e.guardian_id) guIds.add(e.guardian_id as string);
      if (e.hub_staff_member_id) staffIds.add(e.hub_staff_member_id as string);
    }

    const guardiansMissingPet = new Set<string>();
    for (const a of (appointments ?? []) as Record<string, unknown>[]) {
      if (!a.pet_id && a.guardian_id) guardiansMissingPet.add(a.guardian_id as string);
    }

    const [petByGuardian, gusRes, staffRes, partnerMap] = await Promise.all([
      resolvePrimaryPetIdsByGuardians(clinic_id, guardiansMissingPet),
      guIds.size
        ? supabaseAdmin.from('hub_guardians').select('id, full_name').in('id', [...guIds])
        : Promise.resolve({ data: [] }),
      staffIds.size
        ? supabaseAdmin.from('hub_staff_members').select('id, full_name').in('id', [...staffIds])
        : Promise.resolve({ data: [] }),
      loadPartnerClinicMap(
        clinic_id,
        [
          ...((appointments ?? []) as Record<string, unknown>[]).map(
            (a) => a.hub_partner_clinic_id as string | null,
          ),
          ...((encounters ?? []) as Record<string, unknown>[]).map(
            (e) => e.hub_partner_clinic_id as string | null,
          ),
        ].filter(Boolean) as string[],
      ),
    ]);

    for (const pid of petByGuardian.values()) petIds.add(pid);

    const petMap = await fetchHubPetsMapByIds(petIds);
    const guMap = new Map((gusRes.data ?? []).map((g: { id: string }) => [g.id, g]));
    const staffMap = new Map((staffRes.data ?? []).map((s: { id: string }) => [s.id, s]));

    type BoardItem = Record<string, unknown>;
    const items: BoardItem[] = [];
    const seenEncounterIds = new Set<string>();

    for (const a of (appointments ?? []) as Record<string, unknown>[]) {
      const apptId = a.id as string;
      const enc = encByAppt.get(apptId);
      if (enc) {
        seenEncounterIds.add(enc.id as string);
        const enriched = await enrichEncounter(enc);
        items.push({
          kind: 'encounter',
          encounter_id: enc.id,
          appointment_id: apptId,
          ...enriched,
        });
      } else {
        const guardianId = a.guardian_id as string | null;
        let petId = (a.pet_id as string | null) ?? null;
        if (!petId && guardianId) petId = petByGuardian.get(guardianId) ?? null;
        items.push({
          kind: 'appointment_slot',
          appointment_id: apptId,
          starts_at: a.starts_at,
          ends_at: a.ends_at,
          appointment_status: a.status,
          appointment_kind: a.appointment_kind,
          title: a.title,
          notes: a.notes,
          care_location_kind: a.care_location_kind ?? 'own_unit',
          hub_partner_clinic_id: a.hub_partner_clinic_id ?? null,
          partner_clinic: a.hub_partner_clinic_id
            ? partnerMap.get(a.hub_partner_clinic_id as string) ?? null
            : null,
          service_type: stMap.get(a.hub_service_type_id as string) ?? null,
          pet: petId ? petMap.get(petId) : null,
          guardian: guardianId ? guMap.get(guardianId) : null,
          staff_member: a.hub_staff_member_id ? staffMap.get(a.hub_staff_member_id as string) : null,
          pet_id: petId,
          guardian_id: guardianId,
          hub_staff_member_id: a.hub_staff_member_id,
        });
      }
    }

    for (const e of (encounters ?? []) as Record<string, unknown>[]) {
      if (seenEncounterIds.has(e.id as string)) continue;
      const enriched = await enrichEncounter(e);
      items.push({ kind: 'encounter', encounter_id: e.id, ...enriched });
    }

    const surgeries = await listOperationalSurgeriesForDayBoard({
      clinicId: clinic_id,
      from,
      to,
      staffMemberId: hub_staff_member_id,
    });
    const surgeryByAppt = new Map<string, DayBoardSurgeryRow>();
    const surgeryByEnc = new Map<string, DayBoardSurgeryRow>();
    for (const s of surgeries) {
      if (s.hub_appointment_id) surgeryByAppt.set(s.hub_appointment_id, s);
      if (s.hub_encounter_id) surgeryByEnc.set(s.hub_encounter_id, s);
    }

    const attachSurgery = (item: BoardItem, surgery: DayBoardSurgeryRow) => {
      item.surgery_id = surgery.id;
      item.surgery_title = surgery.title;
      item.surgery_status = surgery.status;
      item.surgery_discharge_at = surgery.discharge_at ?? null;
      if (!item.pet_id && surgery.pet_id) item.pet_id = surgery.pet_id;
      if (!item.guardian_id && surgery.guardian_id) item.guardian_id = surgery.guardian_id;
      if (!item.hub_staff_member_id && surgery.hub_staff_member_id) {
        item.hub_staff_member_id = surgery.hub_staff_member_id;
      }
    };

    const seenSurgeryIds = new Set<string>();
    for (const item of items) {
      const fromAppt = item.appointment_id ? surgeryByAppt.get(item.appointment_id as string) : undefined;
      const fromEnc = item.encounter_id ? surgeryByEnc.get(item.encounter_id as string) : undefined;
      const surgery = fromAppt ?? fromEnc;
      if (surgery) {
        attachSurgery(item, surgery);
        seenSurgeryIds.add(surgery.id);
        continue;
      }
      const group = (item.service_type as { service_group?: string } | null)?.service_group;
      if (group === 'cirurgia') {
        item.surgery_title = (item.title as string | null) ?? null;
        item.surgery_status = (item.appointment_status as string | null) ?? (item.status as string | null) ?? null;
      }
    }

    const extraPetIds = new Set<string>();
    const extraGuIds = new Set<string>();
    const extraStaffIds = new Set<string>();
    for (const s of surgeries) {
      if (s.pet_id && !petMap.has(s.pet_id)) extraPetIds.add(s.pet_id);
      if (s.guardian_id && !guMap.has(s.guardian_id)) extraGuIds.add(s.guardian_id);
      if (s.hub_staff_member_id && !staffMap.has(s.hub_staff_member_id)) extraStaffIds.add(s.hub_staff_member_id);
    }
    for (const item of items) {
      const petId = item.pet_id as string | null | undefined;
      const guId = item.guardian_id as string | null | undefined;
      const staffId = item.hub_staff_member_id as string | null | undefined;
      if (petId && !petMap.has(petId)) extraPetIds.add(petId);
      if (guId && !guMap.has(guId)) extraGuIds.add(guId);
      if (staffId && !staffMap.has(staffId)) extraStaffIds.add(staffId);
    }
    if (extraPetIds.size > 0) {
      const extraPets = await fetchHubPetsMapByIds(extraPetIds);
      for (const [id, pet] of extraPets) petMap.set(id, pet);
    }
    if (extraGuIds.size > 0) {
      const { data: extraGus } = await supabaseAdmin.from('hub_guardians').select('id, full_name').in('id', [...extraGuIds]);
      for (const g of extraGus ?? []) guMap.set((g as { id: string }).id, g);
    }
    if (extraStaffIds.size > 0) {
      const { data: extraStaff } = await supabaseAdmin
        .from('hub_staff_members')
        .select('id, full_name')
        .in('id', [...extraStaffIds]);
      for (const s of extraStaff ?? []) staffMap.set((s as { id: string }).id, s);
    }

    for (const item of items) {
      const petId = item.pet_id as string | null | undefined;
      const guId = item.guardian_id as string | null | undefined;
      const staffId = item.hub_staff_member_id as string | null | undefined;
      if (petId && !item.pet) item.pet = petMap.get(petId) ?? null;
      if (guId && !item.guardian) item.guardian = guMap.get(guId) ?? null;
      if (staffId && !item.staff_member) item.staff_member = staffMap.get(staffId) ?? null;
    }

    for (const s of surgeries) {
      if (seenSurgeryIds.has(s.id)) continue;
      if (s.hub_encounter_id && seenEncounterIds.has(s.hub_encounter_id)) continue;
      const startsAt = s.started_at || s.completed_at || s.scheduled_at || null;
      const completedPending = s.status === 'completed';
      items.push({
        kind: s.hub_encounter_id ? 'encounter' : 'appointment_slot',
        encounter_id: s.hub_encounter_id,
        appointment_id: s.hub_appointment_id,
        starts_at: startsAt,
        appointment_status: s.status === 'in_progress' ? 'in_progress' : completedPending ? 'done' : 'confirmed',
        status: s.hub_encounter_id
          ? s.status === 'in_progress'
            ? 'in_progress'
            : completedPending
              ? 'completed'
              : 'waiting'
          : undefined,
        title: s.title,
        surgery_id: s.id,
        surgery_title: s.title,
        surgery_status: s.status,
        surgery_discharge_at: s.discharge_at ?? null,
        pet: s.pet_id ? petMap.get(s.pet_id) ?? null : null,
        guardian: s.guardian_id ? guMap.get(s.guardian_id) ?? null : null,
        staff_member: s.hub_staff_member_id ? staffMap.get(s.hub_staff_member_id) ?? null : null,
        pet_id: s.pet_id,
        guardian_id: s.guardian_id,
        hub_staff_member_id: s.hub_staff_member_id,
      });
    }

    items.sort((a, b) => {
      const ta = new Date(
        (a.starts_at as string) || (a.started_at as string) || (a.appointment as { starts_at?: string })?.starts_at || 0,
      ).getTime();
      const tb = new Date(
        (b.starts_at as string) || (b.started_at as string) || (b.appointment as { starts_at?: string })?.starts_at || 0,
      ).getTime();
      return ta - tb;
    });

    const apptIdsForAdj = [
      ...new Set(items.map((it) => it.appointment_id as string | null | undefined).filter(Boolean) as string[]),
    ];
    const adjByAppt = await financialAdjustmentFlagsForAppointments(clinic_id, apptIdsForAdj);
    for (const item of items) {
      const aid = item.appointment_id as string | null | undefined;
      if (!aid) continue;
      const f = adjByAppt.get(aid);
      if (f?.financial_adjustment_pending) {
        item.financial_adjustment_pending = true;
        item.comanda_id = f.comanda_id;
      }
    }

    return res.json({
      items,
      date: dateYmd,
      clinic_id,
      clinical_types_configured: true,
    });
  } catch (e: unknown) {
    console.error('getHubEncountersDayBoard', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao carregar fila clínica' });
  }
};

export const listHubEncounters = async (req: Request, res: Response) => {
  try {
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
    const pet_id = req.query.pet_id ? uuidStr.safeParse(req.query.pet_id) : null;
    const status = req.query.status ? encounterStatusSchema.safeParse(req.query.status) : null;
    const staff_id = req.query.hub_staff_member_id ? String(req.query.hub_staff_member_id) : '';

    let q = supabaseAdmin
      .from('hub_encounters')
      .select(ENCOUNTER_SELECT)
      .eq('clinic_id', clinic_id.data)
      .is('deleted_at', null)
      .order('started_at', { ascending: false })
      .limit(100);

    if (pet_id?.success) q = q.eq('pet_id', pet_id.data);
    if (status?.success) q = q.eq('status', status.data);
    if (staff_id === '__na__') q = q.is('hub_staff_member_id', null);
    else if (staff_id) q = q.eq('hub_staff_member_id', staff_id);

    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });
    const enriched = await enrichEncounters((data ?? []) as Record<string, unknown>[]);
    return res.json({ encounters: enriched });
  } catch (e: unknown) {
    console.error('listHubEncounters', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao listar atendimentos' });
  }
};

/** GET /encounters/open-presence — presença clínica aberta do pet (encounter ou encaixe). */
export const getHubOpenClinicalPresence = async (req: Request, res: Response) => {
  try {
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    const pet_id = uuidStr.safeParse(req.query.pet_id);
    if (!clinic_id.success || !pet_id.success) {
      return res.status(400).json({ error: 'clinic_id e pet_id são obrigatórios' });
    }
    const excludeAppointmentId =
      typeof req.query.exclude_appointment_id === 'string' && req.query.exclude_appointment_id
        ? uuidStr.safeParse(req.query.exclude_appointment_id)
        : null;
    if (excludeAppointmentId && !excludeAppointmentId.success) {
      return res.status(400).json({ error: 'exclude_appointment_id inválido' });
    }

    const open = await findOpenClinicalPresenceForPet({
      clinicId: clinic_id.data,
      petId: pet_id.data,
      excludeAppointmentId: excludeAppointmentId?.success ? excludeAppointmentId.data : null,
    });
    if (!open) return res.json({ presence: null });
    const presence = await describeOpenClinicalPresence(clinic_id.data, open);
    return res.json({ presence });
  } catch (e: unknown) {
    console.error('getHubOpenClinicalPresence', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao consultar atendimento em aberto' });
  }
};

export const getHubEncounter = async (req: Request, res: Response) => {
  try {
    const id = uuidStr.safeParse(req.params.id);
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    if (!id.success || !clinic_id.success) {
      return res.status(400).json({ error: 'id e clinic_id são obrigatórios' });
    }
    const { data, error } = await supabaseAdmin
      .from('hub_encounters')
      .select(ENCOUNTER_SELECT)
      .eq('id', id.data)
      .eq('clinic_id', clinic_id.data)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!data) return res.status(404).json({ error: 'Atendimento não encontrado' });
    const encounter = await enrichEncounter(data as Record<string, unknown>);
    return res.json({ encounter });
  } catch (e: unknown) {
    console.error('getHubEncounter', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao carregar atendimento' });
  }
};

/**
 * Registra um encaixe clínico na fila sem iniciar o atendimento.
 * A escolha/criação do caso clínico continua no fluxo "Iniciar atendimento".
 */
export const checkInHubClinicalWalkIn = async (req: Request, res: Response) => {
  try {
    const parsed = checkInClinicalWalkInSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const b = parsed.data;
    const isEmergency = b.encounter_type === 'emergency';

    if (!(await assertOperationalClinicalServiceType(b.clinic_id, b.hub_service_type_id))) {
      return res.status(400).json({
        error: 'O tipo de serviço deve ser da área Clínica, Internação ou Cirurgia.',
      });
    }

    let resolvedGuardianId: string | null = b.guardian_id ?? null;
    if (b.pet_id) {
      if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
        return res.status(400).json({ error: 'Pet inválido' });
      }
      if (!resolvedGuardianId) {
        resolvedGuardianId = await fetchPrimaryGuardianIdForPet(b.pet_id);
      }
      if (!resolvedGuardianId && !isEmergency) {
        return res.status(400).json({
          error:
            'É obrigatório ter um tutor responsável cadastrado e selecionado. Vincule o tutor ao pet na ficha do cliente ou escolha o tutor antes de registrar o encaixe.',
        });
      }
      if (resolvedGuardianId) {
        if (!(await guardianInClinic(b.clinic_id, resolvedGuardianId))) {
          return res.status(400).json({ error: 'Tutor inválido para esta clínica' });
        }
        if (!(await guardianLinkedToPet(b.pet_id, resolvedGuardianId))) {
          return res.status(400).json({ error: 'O tutor informado não está vinculado a este pet' });
        }
      }
      if (b.allow_duplicate_open !== true) {
        const open = await findOpenClinicalPresenceForPet({
          clinicId: b.clinic_id,
          petId: b.pet_id,
        });
        if (open) {
          return res.status(409).json(await openClinicalPresenceConflictPayload(b.clinic_id, open));
        }
      }
    }

    const careKind = b.care_location_kind ?? 'own_unit';
    const careResolved = await resolveCareLocation({
      clinicId: b.clinic_id,
      care_location_kind: careKind,
      hub_partner_clinic_id: b.hub_partner_clinic_id ?? null,
      unit_id: b.unit_id ?? null,
      allowNullUnit: careKind === 'partner_clinic' || isEmergency,
    });
    if (!careResolved.ok) {
      return res.status(400).json({ error: careResolved.error });
    }

    const appointmentId = await createClinicalAgendaAppointment({
      clinic_id: b.clinic_id,
      unit_id: careResolved.value.unit_id,
      pet_id: b.pet_id ?? null,
      guardian_id: resolvedGuardianId,
      hub_staff_member_id: b.hub_staff_member_id ?? null,
      hub_service_type_id: b.hub_service_type_id,
      chief_complaint: b.chief_complaint ?? null,
      appointment_kind: isEmergency ? 'clinical_emergency' : 'clinical_walk_in',
      status: 'checked_in',
      care_location_kind: careResolved.value.care_location_kind,
      hub_partner_clinic_id: careResolved.value.hub_partner_clinic_id,
    });

    return res.status(201).json({ appointment_id: appointmentId });
  } catch (e: unknown) {
    const conflict = e as Error & {
      status?: number;
      payload?: Awaited<ReturnType<typeof openClinicalPresenceConflictPayload>>;
      code?: string;
    };
    if (conflict.status === 409 && conflict.payload) {
      return res.status(409).json(conflict.payload);
    }
    if (conflict.status === 409) {
      return res.status(409).json({
        error: conflict.message || PET_OPEN_CLINICAL_MSG,
        code: conflict.code || PET_OPEN_CLINICAL_CODE,
      });
    }
    console.error('checkInHubClinicalWalkIn', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao registrar encaixe clínico' });
  }
};

export const createHubEncounter = async (req: Request, res: Response) => {
  try {
    const parsed = createEncounterSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const b = parsed.data;

    const encounterType = b.encounter_type ?? 'consultation';
    const isEmergency = encounterType === 'emergency';
    const hasPet = !!b.pet_id;

    if (b.hub_service_type_id) {
      if (!(await assertOperationalClinicalServiceType(b.clinic_id, b.hub_service_type_id))) {
        return res.status(400).json({
          error: 'O tipo de serviço deve ser da área Clínica, Internação ou Cirurgia.',
        });
      }
    }

    if (b.hub_appointment_id) {
      const { data: existing } = await supabaseAdmin
        .from('hub_encounters')
        .select('id')
        .eq('hub_appointment_id', b.hub_appointment_id)
        .is('deleted_at', null)
        .maybeSingle();
      if (existing) {
        return res.status(409).json({ error: 'Já existe atendimento para este agendamento', encounter_id: existing.id });
      }
    }

    const now = new Date().toISOString();

    // Ramo emergência sem pet: pula validações de pet/tutor e não cria caso.
    let resolvedGuardianId: string | null = null;
    let caseId: string | null = null;

    if (hasPet) {
      if (!(await assertPetInClinic(b.clinic_id, b.pet_id!))) {
        return res.status(400).json({ error: 'Pet inválido' });
      }
      resolvedGuardianId = b.guardian_id ?? null;
      if (!resolvedGuardianId) {
        resolvedGuardianId = await fetchPrimaryGuardianIdForPet(b.pet_id!);
      }
      if (!resolvedGuardianId) {
        if (!isEmergency) {
          return res.status(400).json({
            error:
              'É obrigatório ter um tutor responsável cadastrado e selecionado. Vincule o tutor ao pet na ficha do cliente ou escolha o tutor antes de iniciar o atendimento.',
          });
        }
        // Emergência com pet mas sem tutor: segue sem tutor (será identificado depois).
      } else {
        if (!(await guardianInClinic(b.clinic_id, resolvedGuardianId))) {
          return res.status(400).json({ error: 'Tutor inválido para esta clínica' });
        }
        if (!(await guardianLinkedToPet(b.pet_id!, resolvedGuardianId))) {
          return res.status(400).json({ error: 'O tutor informado não está vinculado a este pet' });
        }
      }

      if (b.allow_duplicate_open !== true) {
        const open = await findOpenClinicalPresenceForPet({
          clinicId: b.clinic_id,
          petId: b.pet_id!,
          excludeAppointmentId: b.hub_appointment_id ?? null,
        });
        if (open) {
          return res.status(409).json(await openClinicalPresenceConflictPayload(b.clinic_id, open));
        }
      }
    }

    if (!b.hub_appointment_id && !b.hub_service_type_id) {
      return res.status(400).json({
        error: 'Selecione o serviço clínico para iniciar o atendimento.',
      });
    }

    if (hasPet) {
      // Resolve ou cria o caso clínico apenas quando há pet.
      try {
        caseId = await resolveOrCreateClinicalCase({
          clinic_id: b.clinic_id,
          unit_id: b.unit_id,
          pet_id: b.pet_id!,
          guardian_id: resolvedGuardianId,
          primary_veterinarian_id: b.hub_staff_member_id,
          chief_complaint: b.chief_complaint,
          started_at: now,
          hub_case_id: b.hub_case_id,
          create_new_case: b.create_new_case,
          new_case_title: b.new_case_title,
          reopen_reason: b.reopen_reason,
          reopened_by: req.user?.id ?? null,
        });
      } catch (caseErr: unknown) {
        if (caseErr instanceof CaseSelectionRequiredError || caseErr instanceof CaseReopenRequiredError) {
          return res.status(409).json({ error: caseErr.message, code: caseErr.code });
        }
        return res.status(400).json({ error: (caseErr as Error)?.message || 'Erro ao resolver caso clínico' });
      }
    } else {
      // Emergência sem pet: guarda hub_case_id se o cliente enviar um explicitamente (não criamos, só vinculamos).
      caseId = b.hub_case_id ?? null;
    }

    const createdNewCase = Boolean(hasPet && b.create_new_case && caseId);
    const rollbackNewCase = async () => {
      if (!createdNewCase || !caseId) return;
      await supabaseAdmin
        .from('hub_clinical_cases')
        .update({ status: 'cancelled' })
        .eq('id', caseId)
        .eq('clinic_id', b.clinic_id)
        .eq('status', 'active')
        .is('deleted_at', null);
    };
    const rollbackMirrorAppt = async (apptId: string | null) => {
      if (!apptId || b.hub_appointment_id) return;
      await supabaseAdmin
        .from('hub_appointments')
        .update({ status: 'cancelled' })
        .eq('id', apptId)
        .eq('clinic_id', b.clinic_id)
        .in('status', ['checked_in', 'in_progress'])
        .is('deleted_at', null);
    };

    let effectiveApptId: string | null = b.hub_appointment_id ?? null;
    const careKind = b.care_location_kind ?? 'own_unit';
    let resolvedUnitId = b.unit_id ?? null;
    // Novo atendimento em caso existente: herda a unidade do caso quando o cliente não envia.
    if (!resolvedUnitId && caseId) {
      const { data: caseRow } = await supabaseAdmin
        .from('hub_clinical_cases')
        .select('unit_id')
        .eq('id', caseId)
        .eq('clinic_id', b.clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      resolvedUnitId = (caseRow?.unit_id as string | null | undefined) ?? null;
    }
    const careResolved = await resolveCareLocation({
      clinicId: b.clinic_id,
      care_location_kind: careKind,
      hub_partner_clinic_id: b.hub_partner_clinic_id ?? null,
      unit_id: resolvedUnitId,
      allowNullUnit: careKind === 'partner_clinic' || isEmergency,
    });
    if (!careResolved.ok) {
      await rollbackNewCase();
      return res.status(400).json({ error: careResolved.error });
    }

    // Sem slot prévio: sempre espelha na agenda para a recepção ver o pet no consultório.
    if (!effectiveApptId) {
      const mirrorServiceTypeId = b.hub_service_type_id ?? null;
      if (!mirrorServiceTypeId) {
        await rollbackNewCase();
        return res.status(400).json({
          error: 'Selecione o serviço clínico para iniciar o atendimento.',
        });
      }
      if (!(await assertOperationalClinicalServiceType(b.clinic_id, mirrorServiceTypeId))) {
        await rollbackNewCase();
        return res.status(400).json({
          error: 'O tipo de serviço deve ser da área Clínica, Internação ou Cirurgia.',
        });
      }
      try {
        effectiveApptId = await createClinicalAgendaAppointment({
          clinic_id: b.clinic_id,
          unit_id: careResolved.value.unit_id,
          pet_id: b.pet_id ?? null,
          guardian_id: resolvedGuardianId,
          hub_staff_member_id: b.hub_staff_member_id ?? null,
          hub_service_type_id: mirrorServiceTypeId,
          chief_complaint: b.chief_complaint ?? null,
          appointment_kind: encounterType === 'emergency' ? 'clinical_emergency' : 'clinical_walk_in',
          status: 'in_progress',
          care_location_kind: careResolved.value.care_location_kind,
          hub_partner_clinic_id: careResolved.value.hub_partner_clinic_id,
        });
      } catch (slotErr: unknown) {
        await rollbackNewCase();
        const conflict = slotErr as Error & {
          status?: number;
          payload?: Awaited<ReturnType<typeof openClinicalPresenceConflictPayload>>;
          code?: string;
        };
        if (conflict.status === 409 && conflict.payload) {
          return res.status(409).json(conflict.payload);
        }
        if (conflict.status === 409) {
          return res.status(409).json({
            error: conflict.message || PET_OPEN_CLINICAL_MSG,
            code: conflict.code || PET_OPEN_CLINICAL_CODE,
          });
        }
        return res.status(400).json({ error: (slotErr as Error).message || 'Erro ao criar encaixe na agenda' });
      }
    }

    const insert = {
      clinic_id: b.clinic_id,
      unit_id: careResolved.value.unit_id,
      care_location_kind: careResolved.value.care_location_kind,
      hub_partner_clinic_id: careResolved.value.hub_partner_clinic_id,
      pet_id: b.pet_id ?? null,
      guardian_id: resolvedGuardianId,
      hub_appointment_id: effectiveApptId,
      hub_staff_member_id: b.hub_staff_member_id ?? null,
      hub_service_type_id: b.hub_service_type_id ?? null,
      hub_case_id: caseId,
      encounter_type: encounterType,
      status: 'in_progress' as const,
      chief_complaint: b.chief_complaint ?? null,
      summary_notes: b.summary_notes ?? null,
      started_at: now,
    };

    const { data, error } = await supabaseAdmin.from('hub_encounters').insert(insert).select(ENCOUNTER_SELECT).single();
    if (error) {
      await rollbackMirrorAppt(effectiveApptId);
      await rollbackNewCase();
      if (isOpenPresenceUniqueViolation(error) && b.pet_id) {
        const open = await findOpenClinicalPresenceForPet({
          clinicId: b.clinic_id,
          petId: b.pet_id,
          excludeAppointmentId: effectiveApptId,
        });
        if (open) return res.status(409).json(await openClinicalPresenceConflictPayload(b.clinic_id, open));
        return res.status(409).json({ error: PET_OPEN_CLINICAL_MSG, code: PET_OPEN_CLINICAL_CODE });
      }
      return res.status(500).json({ error: error.message });
    }

    if (effectiveApptId) {
      await supabaseAdmin
        .from('hub_appointments')
        .update({ status: 'in_progress' })
        .eq('id', effectiveApptId)
        .eq('clinic_id', b.clinic_id);
    }

    const enc = data as Record<string, unknown>;
    // Só registra no timeline quando o pet já foi identificado.
    if (hasPet && caseId) {
      void recordTimelineEvent({
        clinic_id: b.clinic_id,
        pet_id: b.pet_id!,
        hub_case_id: caseId,
        hub_encounter_id: enc.id as string,
        event_type: 'encounter_created',
        ref_type: 'encounter',
        ref_id: enc.id as string,
        title: 'Atendimento iniciado',
        body: b.chief_complaint ?? null,
      });
    }

    const encounter = await enrichEncounter(enc);
    return res.status(201).json({ encounter });
  } catch (e: unknown) {
    console.error('createHubEncounter', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao criar atendimento' });
  }
};

/** POST /encounters/open-from-appointment
 *
 * Único ponto de criação de encounter a partir de um slot na agenda clínica.
 * Aceita overrides opcionais de caso clínico que têm precedência sobre os
 * campos intake_* do agendamento (usados pelo modal "Iniciar atendimento").
 * Para appointment_kind === 'clinical_emergency', permite ausência de pet_id.
 */
export const openHubEncounterFromAppointment = async (req: Request, res: Response) => {
  try {
    const body = z
      .object({
        clinic_id: uuidStr,
        hub_appointment_id: uuidStr,
        hub_case_id: uuidStr.optional().nullable(),
        create_new_case: z.boolean().optional(),
        new_case_title: z.string().max(200).optional().nullable(),
        reopen_reason: z.string().trim().min(8).max(1000).optional().nullable(),
        allow_duplicate_open: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: body.error.flatten() });

    const { clinic_id, hub_appointment_id } = body.data;

    const { data: existing } = await supabaseAdmin
      .from('hub_encounters')
      .select(ENCOUNTER_SELECT)
      .eq('hub_appointment_id', hub_appointment_id)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();

    if (existing) {
      const encounter = await enrichEncounter(existing as Record<string, unknown>);
      return res.json({ encounter, created: false });
    }

    const { data: appt, error: apptErr } = await supabaseAdmin
      .from('hub_appointments')
      .select(
        'id, clinic_id, unit_id, pet_id, guardian_id, hub_staff_member_id, notes, title, appointment_kind, intake_hub_case_id, intake_create_new_case, intake_new_case_title, care_location_kind, hub_partner_clinic_id',
      )
      .eq('id', hub_appointment_id)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (apptErr) return res.status(500).json({ error: apptErr.message });
    if (!appt) return res.status(404).json({ error: 'Agendamento não encontrado' });

    const apptRow = appt as Record<string, unknown>;
    const apptKind = (apptRow.appointment_kind as string | null | undefined) ?? 'standard';
    const isEmergency = apptKind === 'clinical_emergency';

    const petId = (apptRow.pet_id as string | null | undefined) ?? null;

    if (!petId && !isEmergency) {
      return res.status(400).json({
        error: 'Agendamento sem pet associado. Informe o pet antes de iniciar o atendimento.',
      });
    }

    const encounterType: string = isEmergency ? 'emergency' : 'consultation';
    const now = new Date().toISOString();

    // Slot sem responsável: quem inicia assume (fila compartilhada).
    const existingStaffId = (apptRow.hub_staff_member_id as string | null | undefined) ?? null;
    const actorStaffId = await resolveStaffIdForUser(clinic_id, req.user?.id);
    let claimedStaffId = existingStaffId;
    if (!claimedStaffId && actorStaffId) {
      const { data: claimed, error: claimErr } = await supabaseAdmin
        .from('hub_appointments')
        .update({ hub_staff_member_id: actorStaffId })
        .eq('id', hub_appointment_id)
        .eq('clinic_id', clinic_id)
        .is('hub_staff_member_id', null)
        .is('deleted_at', null)
        .select('id, hub_staff_member_id')
        .maybeSingle();
      if (claimErr) return res.status(500).json({ error: claimErr.message });
      if (claimed?.hub_staff_member_id) {
        claimedStaffId = claimed.hub_staff_member_id as string;
      } else {
        const { data: raced } = await supabaseAdmin
          .from('hub_appointments')
          .select('hub_staff_member_id')
          .eq('id', hub_appointment_id)
          .eq('clinic_id', clinic_id)
          .maybeSingle();
        const racedStaff = (raced?.hub_staff_member_id as string | null | undefined) ?? null;
        if (racedStaff && racedStaff !== actorStaffId) {
          return res.status(409).json({
            error: 'Outro profissional já assumiu este atendimento. Atualize a fila.',
            code: 'APPOINTMENT_CLAIMED_BY_OTHER',
          });
        }
        claimedStaffId = racedStaff ?? actorStaffId;
      }
    }

    // Overrides do body têm precedência sobre os campos intake_* do agendamento
    const intakeCaseId = body.data.hub_case_id !== undefined
      ? body.data.hub_case_id
      : ((apptRow.intake_hub_case_id as string | null | undefined) ?? null);
    const intakeCreateNew = body.data.create_new_case !== undefined
      ? body.data.create_new_case
      : apptRow.intake_create_new_case === true;
    const intakeNewTitle = body.data.new_case_title !== undefined
      ? body.data.new_case_title
      : ((apptRow.intake_new_case_title as string | null | undefined) ?? null);

    let caseId: string | null = null;
    let resolvedGuardianId: string | null = null;
    const createdNewCase = Boolean(petId && intakeCreateNew);

    if (petId) {
      let apptGuardianId = (apptRow.guardian_id as string | null | undefined) ?? null;
      if (!apptGuardianId) {
        apptGuardianId = await fetchPrimaryGuardianIdForPet(petId);
      }
      if (!apptGuardianId) {
        return res.status(400).json({
          error:
            'Agendamento sem tutor e o pet não possui tutor principal. Informe o tutor no agendamento ou vincule-o ao pet antes de abrir o atendimento.',
        });
      }
      resolvedGuardianId = apptGuardianId;

      if (body.data.allow_duplicate_open !== true) {
        const open = await findOpenClinicalPresenceForPet({
          clinicId: clinic_id,
          petId,
          excludeAppointmentId: hub_appointment_id,
        });
        if (open) {
          return res.status(409).json(await openClinicalPresenceConflictPayload(clinic_id, open));
        }
      }

      try {
        caseId = await resolveOrCreateClinicalCase({
          clinic_id,
          unit_id: apptRow.unit_id as string | null,
          pet_id: petId,
          guardian_id: apptGuardianId,
          primary_veterinarian_id: claimedStaffId,
          chief_complaint: apptRow.notes as string | null,
          started_at: now,
          hub_case_id: intakeCaseId,
          create_new_case: intakeCreateNew,
          new_case_title: intakeNewTitle,
          appointment_title: (apptRow.title as string | null | undefined) ?? null,
          reopen_reason: body.data.reopen_reason,
          reopened_by: req.user?.id ?? null,
        });
      } catch (caseErr: unknown) {
        if (caseErr instanceof CaseSelectionRequiredError || caseErr instanceof CaseReopenRequiredError) {
          return res.status(409).json({ error: caseErr.message, code: caseErr.code });
        }
        return res.status(400).json({ error: (caseErr as Error)?.message || 'Erro ao resolver caso clínico' });
      }
    }

    const { data, error } = await supabaseAdmin
      .from('hub_encounters')
      .insert({
        clinic_id,
        unit_id: apptRow.unit_id,
        care_location_kind: (apptRow.care_location_kind as string) ?? 'own_unit',
        hub_partner_clinic_id: (apptRow.hub_partner_clinic_id as string | null) ?? null,
        pet_id: petId,
        guardian_id: resolvedGuardianId,
        hub_appointment_id,
        hub_staff_member_id: claimedStaffId,
        hub_case_id: caseId,
        encounter_type: encounterType,
        status: 'in_progress',
        chief_complaint: apptRow.notes,
        started_at: now,
      })
      .select(ENCOUNTER_SELECT)
      .single();
    if (error) {
      if (createdNewCase && caseId) {
        await supabaseAdmin
          .from('hub_clinical_cases')
          .update({ status: 'cancelled' })
          .eq('id', caseId)
          .eq('clinic_id', clinic_id)
          .eq('status', 'active')
          .is('deleted_at', null);
      }
      if (isOpenPresenceUniqueViolation(error) && petId) {
        const open = await findOpenClinicalPresenceForPet({
          clinicId: clinic_id,
          petId,
          excludeAppointmentId: hub_appointment_id,
        });
        if (open) return res.status(409).json(await openClinicalPresenceConflictPayload(clinic_id, open));
        return res.status(409).json({ error: PET_OPEN_CLINICAL_MSG, code: PET_OPEN_CLINICAL_CODE });
      }
      return res.status(500).json({ error: error.message });
    }

    await supabaseAdmin
      .from('hub_appointments')
      .update({
        status: 'in_progress',
        ...(claimedStaffId && !existingStaffId ? { hub_staff_member_id: claimedStaffId } : {}),
        intake_hub_case_id: null,
        intake_create_new_case: null,
        intake_new_case_title: null,
      })
      .eq('id', hub_appointment_id)
      .eq('clinic_id', clinic_id);

    await attachEncounterToAppointmentSurgery({
      clinicId: clinic_id,
      appointmentId: hub_appointment_id,
      encounterId: (data as Record<string, unknown>).id as string,
      caseId,
    });

    if (petId) {
      await recordTimelineEvent({
        clinic_id,
        pet_id: petId,
        hub_case_id: caseId ?? null,
        hub_encounter_id: (data as Record<string, unknown>).id as string,
        event_type: 'encounter_created',
        title: 'Atendimento iniciado',
        ref_type: 'encounter',
        ref_id: (data as Record<string, unknown>).id as string,
      });
    }

    const encounter = await enrichEncounter(data as Record<string, unknown>);
    return res.status(201).json({ encounter, created: true });
  } catch (e: unknown) {
    console.error('openHubEncounterFromAppointment', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao abrir atendimento' });
  }
};

export const patchHubEncounter = async (req: Request, res: Response) => {
  try {
    const id = uuidStr.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: 'id inválido' });
    const parsed = patchEncounterSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const b = parsed.data;

    const { data: existingRow, error: exErr } = await supabaseAdmin
      .from('hub_encounters')
      .select(
        'id, pet_id, guardian_id, clinic_id, status, hub_case_id, operational_phase, unit_id, care_location_kind, hub_partner_clinic_id, hub_appointment_id',
      )
      .eq('id', id.data)
      .eq('clinic_id', b.clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (exErr) return res.status(500).json({ error: exErr.message });
    if (!existingRow) return res.status(404).json({ error: 'Atendimento não encontrado' });

    const existing = existingRow as {
      id: string;
      pet_id: string | null;
      guardian_id: string | null;
      clinic_id: string;
      status: string;
      hub_case_id: string | null;
      operational_phase: string | null;
      unit_id: string | null;
      care_location_kind: string | null;
      hub_partner_clinic_id: string | null;
      hub_appointment_id: string | null;
    };

    if (existing.status === 'completed') {
      return res.status(400).json({ error: 'Use o endpoint de emenda para editar atendimentos já finalizados.' });
    }

    if (b.operational_phase !== undefined) {
      if (existing.status !== 'in_progress') {
        return res.status(400).json({
          error: 'Fase operacional só pode ser alterada em atendimentos em andamento.',
        });
      }
    }

    let petDeathPending:
      | import('./petDeathService').PetDeathPendingCounts
      | undefined;
    if (b.clinical_outcome === 'death') {
      const petIdForDeath = b.pet_id ?? existing.pet_id;
      if (!petIdForDeath) {
        return res.status(400).json({ error: 'Pet obrigatório para registrar óbito no atendimento' });
      }
      if (!b.pet_death?.death_type) {
        return res.status(400).json({
          error: 'Informe pet_death.death_type para registrar óbito no atendimento',
          code: 'pet_death_required',
        });
      }
      const { registerPetDeath } = await import('./petDeathService');
      const deathResult = await registerPetDeath({
        clinic_id: b.clinic_id,
        pet_id: petIdForDeath,
        deceased_at: b.pet_death.deceased_at ?? new Date().toISOString(),
        death_type: b.pet_death.death_type,
        death_cause: b.pet_death.death_cause ?? null,
        death_notes: b.pet_death.death_notes ?? null,
        death_source: 'encounter',
        death_ref_id: id.data,
        archive: b.pet_death.archive ?? false,
        hub_case_id: b.hub_case_id ?? existing.hub_case_id,
        hub_encounter_id: id.data,
        actor_user_id: req.user?.id ?? null,
      });
      if (!deathResult.ok) {
        return res.status(deathResult.status).json({ error: deathResult.error, code: deathResult.code });
      }
      petDeathPending = deathResult.pending;
    }

    // Validação de guardian_id: não remover, mas permitir primeira atribuição a partir de null.
    if (b.guardian_id !== undefined) {
      const gid = b.guardian_id;
      if (gid === null) {
        return res.status(400).json({
          error: 'Não é permitido remover o tutor pelo PATCH. Use outro tutor vinculado ao pet.',
        });
      }
      if (!(await guardianInClinic(b.clinic_id, gid))) {
        return res.status(400).json({ error: 'Tutor inválido para esta clínica' });
      }
      // Só valida vínculo pet-tutor se o atendimento já tiver um pet identificado.
      if (existing.pet_id) {
        if (!(await guardianLinkedToPet(existing.pet_id, gid))) {
          return res.status(400).json({
            error: 'Este tutor não está vinculado a este pet. Vincule na ficha do cliente ou do pet antes de associar.',
          });
        }
      }
    }

    // Validação e cópia de identidade ao setar pet_id.
    if (b.pet_id !== undefined && b.pet_id !== null) {
      if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
        return res.status(400).json({ error: 'Pet inválido para esta clínica' });
      }
    }

    // Ao setar hub_case_id: validar caso e copiar pet_id/guardian_id quando ainda ausentes no encounter.
    if (b.hub_case_id !== undefined && b.hub_case_id !== null) {
      const { data: caseRow } = await supabaseAdmin
        .from('hub_clinical_cases')
        .select('id, pet_id, guardian_id_snapshot')
        .eq('id', b.hub_case_id)
        .eq('clinic_id', b.clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      if (!caseRow) {
        return res.status(400).json({ error: 'Caso clínico inválido para esta clínica' });
      }
      const cRow = caseRow as { id: string; pet_id: string | null; guardian_id_snapshot: string | null };
      // Copiar pet_id do caso para o encounter se ainda não tiver.
      if (!existing.pet_id && cRow.pet_id) {
        if (b.pet_id === undefined) {
          (b as Record<string, unknown>).pet_id = cRow.pet_id;
        }
      }
      // Copiar guardian quando o encounter ainda não tiver.
      if (!existing.guardian_id && cRow.guardian_id_snapshot) {
        if (b.guardian_id === undefined) {
          // Aplica somente se o guardian ainda pertence à clínica.
          if (await guardianInClinic(b.clinic_id, cRow.guardian_id_snapshot)) {
            (b as Record<string, unknown>).guardian_id = cRow.guardian_id_snapshot;
          }
        }
      }
      // Se o caso tem pet mas o guardian não veio do snapshot, tenta o tutor principal do pet.
      if (!existing.guardian_id && !b.guardian_id && (b.pet_id ?? existing.pet_id)) {
        const derivedPetId = (b.pet_id ?? existing.pet_id) as string;
        const primaryGu = await fetchPrimaryGuardianIdForPet(derivedPetId);
        if (primaryGu && (await guardianInClinic(b.clinic_id, primaryGu))) {
          (b as Record<string, unknown>).guardian_id = primaryGu;
        }
      }
    }

    const hasClinicalWrite =
      Boolean(b.clinical_ops?.length) ||
      b.chief_complaint !== undefined ||
      b.summary_notes !== undefined ||
      b.anamnesis !== undefined ||
      b.physical_exam !== undefined ||
      b.diagnosis !== undefined;

    if (hasClinicalWrite) {
      const written = await writeClinicalEncounter({
        encounterId: id.data,
        clinicId: b.clinic_id,
        expectedRevision: b.expected_revision,
        actorUserId: req.user?.id ?? null,
        source: 'hub_ui',
        operations: b.clinical_ops as ClinicalOperation[] | undefined,
        legacyPatch: b.clinical_ops?.length
          ? undefined
          : {
              chief_complaint: b.chief_complaint,
              summary_notes: b.summary_notes,
              anamnesis: b.anamnesis ?? undefined,
              physical_exam: b.physical_exam ?? undefined,
              diagnosis: b.diagnosis ?? undefined,
            },
      });
      if (!written.ok) {
        return res.status(written.status).json({
          error: written.message,
          code: written.code,
          current_revision: written.currentRevision,
          current: written.current,
        });
      }
    }

    const patch: Record<string, unknown> = {};
    if (b.status !== undefined) {
      // Finalização com efeitos colaterais deve usar POST /complete — mas se o status
      // completed chegar via PATCH, garanta completed_at para handoff/caixa.
      if (b.status === 'completed') {
        return res.status(400).json({
          error: 'Para finalizar o atendimento use a ação de conclusão (completed_at obrigatório).',
        });
      }
      patch.status = b.status;
      if (b.status === 'cancelled') {
        patch.completed_at = new Date().toISOString();
      }
    }
    if (b.hub_staff_member_id !== undefined) patch.hub_staff_member_id = b.hub_staff_member_id;
    if (b.guardian_id !== undefined) patch.guardian_id = b.guardian_id;
    if (b.pet_id !== undefined) patch.pet_id = b.pet_id;
    if (b.hub_case_id !== undefined) patch.hub_case_id = b.hub_case_id;
    if (b.operational_phase !== undefined) patch.operational_phase = b.operational_phase;

    if (
      b.care_location_kind !== undefined ||
      b.hub_partner_clinic_id !== undefined ||
      b.unit_id !== undefined
    ) {
      const nextKind =
        b.care_location_kind ??
        ((existing.care_location_kind as 'own_unit' | 'partner_clinic' | null) ?? 'own_unit');
      const nextPartner =
        b.hub_partner_clinic_id !== undefined
          ? b.hub_partner_clinic_id
          : existing.hub_partner_clinic_id;
      const nextUnit = b.unit_id !== undefined ? b.unit_id : existing.unit_id;
      const careResolved = await resolveCareLocation({
        clinicId: b.clinic_id,
        care_location_kind: nextKind,
        hub_partner_clinic_id: nextPartner,
        unit_id: nextUnit,
        existing: {
          care_location_kind: (existing.care_location_kind as 'own_unit' | 'partner_clinic' | null) ?? 'own_unit',
          hub_partner_clinic_id: existing.hub_partner_clinic_id,
        },
        allowNullUnit: nextKind === 'partner_clinic',
        requireActivePartner: b.hub_partner_clinic_id !== undefined || b.care_location_kind === 'partner_clinic',
      });
      if (!careResolved.ok) {
        return res.status(400).json({ error: careResolved.error });
      }
      patch.care_location_kind = careResolved.value.care_location_kind;
      patch.hub_partner_clinic_id = careResolved.value.hub_partner_clinic_id;
      patch.unit_id = careResolved.value.unit_id;
    }

    // Cancelamento: estorna vacinas/vermífugos aplicados na clínica.
    // Por padrão, NÃO devolve automaticamente ao estoque vendável (`stockDisposition = 'applied'`),
    // pois doses já registradas em atendimento podem ter sido aplicadas/abertas.
    // Se o chamador informar explicitamente `preventive_stock_disposition: 'entry_error' | 'unsellable'`, respeita.
    // Se alguma aplicação já foi faturada, bloqueia o cancelamento (nada é estornado).
    if (patch.status === 'cancelled' && String(existing.status ?? '') !== 'cancelled') {
      const cancelBlock = await findEncounterCancelBlockReason({
        clinicId: b.clinic_id,
        encounterId: id.data,
        petId: existing.pet_id,
      });
      if (cancelBlock) {
        return res.status(409).json({ error: cancelBlock, code: 'ENCOUNTER_CANCEL_BLOCKED' });
      }
      const rawDisp = req.body?.preventive_stock_disposition;
      const stockDisposition =
        rawDisp === 'entry_error' || rawDisp === 'unsellable' || rawDisp === 'applied'
          ? rawDisp
          : 'applied';
      const reversal = await reversePreventiveRecordsForEncounter({
        clinicId: b.clinic_id,
        encounterId: id.data,
        actorUserId: req.user?.id ?? null,
        reason: 'Cancelamento do atendimento clínico',
        stockDisposition,
      });
      if (!reversal.ok) {
        return res.status(reversal.status).json({ error: reversal.error });
      }
    }

    let data: Record<string, unknown> | null = null;
    if (Object.keys(patch).length > 0) {
      const updated = await supabaseAdmin
        .from('hub_encounters')
        .update(patch)
        .eq('id', id.data)
        .eq('clinic_id', b.clinic_id)
        .is('deleted_at', null)
        .select(ENCOUNTER_SELECT)
        .maybeSingle();
      if (updated.error) return res.status(500).json({ error: updated.error.message });
      data = updated.data as Record<string, unknown> | null;
    } else {
      const reloaded = await supabaseAdmin
        .from('hub_encounters')
        .select(ENCOUNTER_SELECT)
        .eq('id', id.data)
        .eq('clinic_id', b.clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      if (reloaded.error) return res.status(500).json({ error: reloaded.error.message });
      data = reloaded.data as Record<string, unknown> | null;
    }
    if (!data) return res.status(404).json({ error: 'Atendimento não encontrado' });
    if (patch.status === 'cancelled') {
      const linkedApptId =
        (data as { hub_appointment_id?: string | null }).hub_appointment_id ?? existing.hub_appointment_id;
      const waiveReason = 'Cancelamento do atendimento clínico';
      await handleComandaAfterOperationalCancel(b.clinic_id, 'encounter', id.data, { waiveReason });
      await setLinkedAppointmentStatus({
        clinicId: b.clinic_id,
        appointmentId: linkedApptId,
        status: 'cancelled',
      });
      if (linkedApptId) {
        await handleComandaAfterOperationalCancel(b.clinic_id, 'appointment', linkedApptId, { waiveReason });
      }
    }
    if (b.chief_complaint !== undefined) {
      void maybePromoteGenericCaseTitle({
        case_id: (data as { hub_case_id?: string | null }).hub_case_id,
        clinic_id: b.clinic_id,
        candidate: b.chief_complaint,
      });
    }
    const encounter = await enrichEncounter(data as Record<string, unknown>);
    return res.json({
      encounter,
      ...(petDeathPending ? { pet_death_pending: petDeathPending } : {}),
    });
  } catch (e: unknown) {
    console.error('patchHubEncounter', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao atualizar atendimento' });
  }
};

export const completeHubEncounter = async (req: Request, res: Response) => {
  try {
    const id = uuidStr.safeParse(req.params.id);
    const clinic_id = uuidStr.safeParse(req.body?.clinic_id ?? req.query.clinic_id);
    if (!id.success || !clinic_id.success) {
      return res.status(400).json({ error: 'id e clinic_id obrigatórios' });
    }

    const { data: beforeComplete, error: bfErr } = await supabaseAdmin
      .from('hub_encounters')
      .select(
        'guardian_id, pet_id, hub_appointment_id, hub_case_id, chief_complaint, summary_notes, anamnesis, physical_exam, diagnosis, status, clinical_revision',
      )
      .eq('id', id.data)
      .eq('clinic_id', clinic_id.data)
      .is('deleted_at', null)
      .maybeSingle();
    if (bfErr) return res.status(500).json({ error: bfErr.message });
    if (!beforeComplete) return res.status(404).json({ error: 'Atendimento não encontrado' });

    const bf = beforeComplete as {
      guardian_id: string | null;
      pet_id: string | null;
      hub_appointment_id: string | null;
      hub_case_id: string | null;
      chief_complaint: string | null;
      summary_notes: string | null;
      anamnesis: unknown;
      physical_exam: unknown;
      diagnosis: unknown;
      status: string;
      clinical_revision: number | null;
    };

    if (bf.status === 'cancelled') {
      return res.status(409).json({
        error: 'Não é possível finalizar um atendimento cancelado.',
      });
    }

    const expectedRevisionRaw = req.body?.expected_revision;
    if (expectedRevisionRaw !== undefined && expectedRevisionRaw !== null && expectedRevisionRaw !== '') {
      const expectedRevision = Number(expectedRevisionRaw);
      const currentRevision = Number(bf.clinical_revision ?? 0);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
        return res.status(400).json({ error: 'expected_revision inválido' });
      }
      if (expectedRevision !== currentRevision) {
        return res.status(409).json({
          error: 'O prontuário mudou. Recarregue o atendimento antes de finalizar.',
          code: 'CLINICAL_REVISION_CONFLICT',
          current_revision: currentRevision,
        });
      }
    }

    if (bf.hub_appointment_id) {
      const { data: linkedAppt, error: apptErr } = await supabaseAdmin
        .from('hub_appointments')
        .select('status')
        .eq('id', bf.hub_appointment_id)
        .eq('clinic_id', clinic_id.data)
        .is('deleted_at', null)
        .maybeSingle();
      if (apptErr) return res.status(500).json({ error: apptErr.message });
      const apptStatus = String((linkedAppt as { status?: string } | null)?.status ?? '');
      if (apptStatus === 'cancelled' || apptStatus === 'no_show') {
        return res.status(409).json({
          error:
            'Não é possível finalizar: o agendamento foi cancelado ou marcado como falta.',
        });
      }
    }

    const billingId = await resolveBillingIdentity({
      pet_id: bf.pet_id,
      guardian_id: bf.guardian_id,
      hub_case_id: bf.hub_case_id,
      clinic_id: clinic_id.data,
    });

    if (!billingId) {
      return res.status(409).json({
        error:
          'Para finalizar, associe tutor e pet ao atendimento — ou vincule um caso clínico que possua pet/tutor cadastrado. Em urgência, a identificação é obrigatória para encerramento.',
      });
    }

    if (!hasMinimumClinicalContent(bf)) {
      return res.status(409).json({
        error:
          'Para finalizar, registre a queixa principal ou o SOAP (anamnese, exame físico ou diagnóstico).',
      });
    }

    const now = new Date().toISOString();

    // Denormaliza identidade faturável no encounter antes de concluir (quando resolvida via caso).
    const identityPatch: Record<string, unknown> = {};
    if (!bf.pet_id && billingId.pet_id) identityPatch.pet_id = billingId.pet_id;
    if (!bf.guardian_id && billingId.guardian_id) identityPatch.guardian_id = billingId.guardian_id;
    if (Object.keys(identityPatch).length > 0) {
      await supabaseAdmin
        .from('hub_encounters')
        .update(identityPatch)
        .eq('id', id.data)
        .eq('clinic_id', clinic_id.data);
    }

    let completeQuery = supabaseAdmin
      .from('hub_encounters')
      .update({ status: 'completed', completed_at: now })
      .eq('id', id.data)
      .eq('clinic_id', clinic_id.data)
      .in('status', ['waiting', 'in_progress'])
      .is('deleted_at', null);
    if (expectedRevisionRaw !== undefined && expectedRevisionRaw !== null && expectedRevisionRaw !== '') {
      completeQuery = completeQuery.eq('clinical_revision', Number(expectedRevisionRaw));
    }
    const { data, error } = await completeQuery.select(ENCOUNTER_SELECT).maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!data) {
      if (expectedRevisionRaw !== undefined && expectedRevisionRaw !== null && expectedRevisionRaw !== '') {
        const { data: latest } = await supabaseAdmin
          .from('hub_encounters')
          .select('status, clinical_revision')
          .eq('id', id.data)
          .eq('clinic_id', clinic_id.data)
          .is('deleted_at', null)
          .maybeSingle();
        const latestRevision = Number((latest as { clinical_revision?: number } | null)?.clinical_revision ?? 0);
        if (latest && latestRevision !== Number(expectedRevisionRaw)) {
          return res.status(409).json({
            error: 'O prontuário mudou. Recarregue o atendimento antes de finalizar.',
            code: 'CLINICAL_REVISION_CONFLICT',
            current_revision: latestRevision,
          });
        }
      }
      // Race: cancel∥complete — encounter já não está waiting/in_progress.
      return res.status(409).json({
        error: 'Não é possível finalizar este atendimento (cancelado ou já concluído).',
      });
    }

    const enc = data as Record<string, unknown>;
    const resolvedPetId = (enc.pet_id as string | null) ?? billingId.pet_id;

    if (enc.hub_appointment_id) {
      await setLinkedAppointmentStatus({
        clinicId: clinic_id.data,
        appointmentId: enc.hub_appointment_id as string,
        status: 'done',
      });
    }

    if (resolvedPetId) {
      await supabaseAdmin.from('hub_encounter_events').insert({
        clinic_id: clinic_id.data,
        pet_id: resolvedPetId,
        hub_encounter_id: id.data,
        event_type: 'consultation',
        title: 'Consulta finalizada',
        body: bf.chief_complaint ?? null,
        event_at: now,
      });
    }

    if (resolvedPetId) {
      void recordTimelineEvent({
        clinic_id: clinic_id.data,
        pet_id: resolvedPetId,
        hub_case_id: enc.hub_case_id as string | null,
        hub_encounter_id: id.data,
        event_type: 'encounter_completed',
        ref_type: 'encounter',
        ref_id: id.data,
        title: 'Atendimento finalizado',
        body: bf.chief_complaint ?? null,
        event_at: now,
      });
    }

    void maybePromoteGenericCaseTitle({
      case_id: (enc.hub_case_id as string | null) ?? bf.hub_case_id,
      clinic_id: clinic_id.data,
      candidate: bf.chief_complaint,
    });

    void syncOpenComandasAfterEncounterCompleted(clinic_id.data, id.data);
    if (resolvedPetId) {
      const { scheduleReceptionSync } = await import('./receptionSync');
      scheduleReceptionSync(clinic_id.data, resolvedPetId);
    }

    const changedBy = (req.body?.changed_by as string | undefined) ?? null;
    void saveEncounterSnapshot({
      clinic_id: clinic_id.data,
      encounter_id: id.data,
      document: enc,
      changed_by: changedBy,
      change_reason: 'Finalização do atendimento',
    });

    const encounter = await enrichEncounter(enc);
    return res.json({ encounter });
  } catch (e: unknown) {
    console.error('completeHubEncounter', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao finalizar atendimento' });
  }
};

/** PATCH /encounters/:id/amend — edição pós-finalização com motivo obrigatório e snapshot. */
export const amendHubEncounter = async (req: Request, res: Response) => {
  try {
    const id = uuidStr.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: 'id inválido' });

    const parsed = amendEncounterSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const b = parsed.data;

    const { data: current } = await supabaseAdmin
      .from('hub_encounters')
      .select(ENCOUNTER_SELECT)
      .eq('id', id.data)
      .eq('clinic_id', b.clinic_id)
      .is('deleted_at', null)
      .maybeSingle();

    if (!current) return res.status(404).json({ error: 'Atendimento não encontrado' });
    if ((current as Record<string, unknown>).status !== 'completed') {
      return res.status(400).json({ error: 'Emenda só é permitida em atendimentos finalizados' });
    }

    const hasClinicalWrite =
      Boolean(b.clinical_ops?.length) ||
      b.chief_complaint !== undefined ||
      b.summary_notes !== undefined ||
      b.anamnesis !== undefined ||
      b.physical_exam !== undefined ||
      b.diagnosis !== undefined;

    if (hasClinicalWrite) {
      const written = await writeClinicalEncounter({
        encounterId: id.data,
        clinicId: b.clinic_id,
        expectedRevision: b.expected_revision,
        actorUserId: req.user?.id ?? b.changed_by ?? null,
        source: 'hub_ui',
        allowCompleted: true,
        operations: b.clinical_ops as ClinicalOperation[] | undefined,
        legacyPatch: b.clinical_ops?.length
          ? undefined
          : {
              chief_complaint: b.chief_complaint,
              summary_notes: b.summary_notes,
              anamnesis: b.anamnesis ?? undefined,
              physical_exam: b.physical_exam ?? undefined,
              diagnosis: b.diagnosis ?? undefined,
            },
      });
      if (!written.ok) {
        return res.status(written.status).json({
          error: written.message,
          code: written.code,
          current_revision: written.currentRevision,
          current: written.current,
        });
      }
    }

    const patch: Record<string, unknown> = {};
    if (b.hub_staff_member_id !== undefined) patch.hub_staff_member_id = b.hub_staff_member_id;

    if (!hasClinicalWrite && Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'Nenhum campo para atualizar' });
    }

    let data: Record<string, unknown> | null = null;
    if (Object.keys(patch).length > 0) {
      const updated = await supabaseAdmin
        .from('hub_encounters')
        .update(patch)
        .eq('id', id.data)
        .eq('clinic_id', b.clinic_id)
        .is('deleted_at', null)
        .select(ENCOUNTER_SELECT)
        .maybeSingle();
      if (updated.error) return res.status(500).json({ error: updated.error.message });
      data = updated.data as Record<string, unknown> | null;
    } else {
      const reloaded = await supabaseAdmin
        .from('hub_encounters')
        .select(ENCOUNTER_SELECT)
        .eq('id', id.data)
        .eq('clinic_id', b.clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      if (reloaded.error) return res.status(500).json({ error: reloaded.error.message });
      data = reloaded.data as Record<string, unknown> | null;
    }

    if (!data) return res.status(404).json({ error: 'Atendimento não encontrado' });

    const enc = data as Record<string, unknown>;

    void saveEncounterSnapshot({
      clinic_id: b.clinic_id,
      encounter_id: id.data,
      document: enc,
      changed_by: b.changed_by ?? null,
      change_reason: b.change_reason,
    });

    const amendPetId = enc.pet_id as string | null;
    if (amendPetId) {
      void recordTimelineEvent({
        clinic_id: b.clinic_id,
        pet_id: amendPetId,
        hub_case_id: enc.hub_case_id as string | null,
        hub_encounter_id: id.data,
        event_type: 'encounter_amended',
        ref_type: 'encounter',
        ref_id: id.data,
        title: 'Atendimento editado após finalização',
        body: b.change_reason,
        created_by: b.changed_by ?? null,
      });
    }

    const encounter = await enrichEncounter(enc);
    return res.json({ encounter });
  } catch (e: unknown) {
    console.error('amendHubEncounter', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao emendar atendimento' });
  }
};

/** GET /encounters/:id/versions — histórico de versões do audit trail. */
export const getHubEncounterVersions = async (req: Request, res: Response) => {
  try {
    const id = uuidStr.safeParse(req.params.id);
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    if (!id.success || !clinic_id.success) {
      return res.status(400).json({ error: 'id e clinic_id obrigatórios' });
    }

    const { data, error } = await supabaseAdmin
      .from('hub_clinical_document_versions')
      .select('id, version_no, changed_by, change_reason, created_at, document')
      .eq('entity_id', id.data)
      .eq('clinic_id', clinic_id.data)
      .order('version_no', { ascending: false });

    if (error) return res.status(500).json({ error: error.message });

    const rows = (data ?? []) as Record<string, unknown>[];
    const staffIds = [...new Set(rows.map((r) => r.changed_by as string).filter(Boolean))];
    const staffMap = new Map<string, { id: string; full_name: string }>();
    if (staffIds.length) {
      const { data: staffRows } = await supabaseAdmin
        .from('hub_staff_members')
        .select('id, full_name')
        .in('id', staffIds);
      for (const s of staffRows ?? []) {
        staffMap.set((s as { id: string }).id, s as { id: string; full_name: string });
      }
    }

    const enriched = rows.map((r) => ({
      ...r,
      document: undefined,
      changed_by_member: staffMap.get(r.changed_by as string) ?? null,
    }));

    return res.json({ versions: enriched });
  } catch (e: unknown) {
    console.error('getHubEncounterVersions', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao carregar versões' });
  }
};
