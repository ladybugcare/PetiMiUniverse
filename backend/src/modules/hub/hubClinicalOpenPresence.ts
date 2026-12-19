import { hasMinimumClinicalContent } from './hubEncounterClinicalContent';

export const PET_OPEN_CLINICAL_CODE = 'PET_OPEN_CLINICAL_PRESENCE';

export const PET_OPEN_CLINICAL_MSG =
  'Este pet já possui um atendimento ou encaixe clínico em aberto. Finalize ou cancele o atual antes de registrar outro.';

const OPEN_ENCOUNTER_STATUSES = ['waiting', 'in_progress'] as const;
const OPEN_APPOINTMENT_STATUSES = ['checked_in', 'in_progress'] as const;
const CLINICAL_QUEUE_APPOINTMENT_KINDS = new Set([
  'clinical_walk_in',
  'clinical_emergency',
  'standard',
]);

export type OpenClinicalPresence = {
  kind: 'encounter' | 'appointment';
  id: string;
  status: string;
};

export type OpenClinicalPresenceDetails = OpenClinicalPresence & {
  hub_appointment_id: string | null;
  title: string | null;
  started_at: string | null;
  linked_hospitalization_id: string | null;
  linked_surgery_id: string | null;
  can_complete: boolean;
  can_cancel: boolean;
  cancel_block_reason: string | null;
  complete_block_reason: string | null;
};

export type OpenClinicalPresenceConflictPayload = {
  error: string;
  code: typeof PET_OPEN_CLINICAL_CODE;
  open_kind: 'encounter' | 'appointment';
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
};

const HOSPITALIZATION_CANCEL_BLOCK =
  'Este pet está internado. Continue a ficha da internação; não cancele o atendimento de admissão por aqui.';
const SURGERY_CANCEL_BLOCK =
  'Este pet tem cirurgia em andamento. Continue a ficha cirúrgica; não cancele o atendimento por aqui.';
const PREVENTIVE_BILLED_CANCEL_BLOCK =
  'Não é possível cancelar: há vacina ou vermífugo já faturado neste atendimento.';
const COMPLETE_NEEDS_CONTENT =
  'Para finalizar, registre a queixa principal ou o SOAP (anamnese, exame físico ou diagnóstico).';
const COMPLETE_NEEDS_IDENTITY =
  'Para finalizar, associe tutor e pet ao atendimento.';
const COMPLETE_APPOINTMENT_ONLY =
  'Este encaixe ainda não tem atendimento iniciado. Cancele o slot ou inicie-o.';

/** Decide a partir de linhas já carregadas (testável sem Supabase). */
export function pickOpenClinicalPresence(opts: {
  encounters: Array<{ id: string; status: string }>;
  appointments: Array<{ id: string; status: string; appointment_kind: string | null }>;
  excludeAppointmentId?: string | null;
  excludeEncounterId?: string | null;
}): OpenClinicalPresence | null {
  const excludeEnc = opts.excludeEncounterId ?? null;
  for (const enc of opts.encounters) {
    if (excludeEnc && enc.id === excludeEnc) continue;
    if ((OPEN_ENCOUNTER_STATUSES as readonly string[]).includes(enc.status)) {
      return { kind: 'encounter', id: enc.id, status: enc.status };
    }
  }

  const excludeAppt = opts.excludeAppointmentId ?? null;
  for (const appt of opts.appointments) {
    if (excludeAppt && appt.id === excludeAppt) continue;
    if (!(OPEN_APPOINTMENT_STATUSES as readonly string[]).includes(appt.status)) continue;
    const kind = appt.appointment_kind ?? 'standard';
    if (!CLINICAL_QUEUE_APPOINTMENT_KINDS.has(kind)) continue;
    return { kind: 'appointment', id: appt.id, status: appt.status };
  }

  return null;
}

/** Busca atendimento/encaixe clínico aberto do pet nesta clínica. */
export async function findOpenClinicalPresenceForPet(opts: {
  clinicId: string;
  petId: string;
  excludeAppointmentId?: string | null;
  excludeEncounterId?: string | null;
}): Promise<OpenClinicalPresence | null> {
  const { supabaseAdmin } = await import('../../config/supabase.js');

  const { data: encounters, error: encErr } = await supabaseAdmin
    .from('hub_encounters')
    .select('id, status')
    .eq('clinic_id', opts.clinicId)
    .eq('pet_id', opts.petId)
    .in('status', [...OPEN_ENCOUNTER_STATUSES])
    .is('deleted_at', null)
    .limit(10);
  if (encErr) throw new Error(encErr.message);

  const { data: appointments, error: apptErr } = await supabaseAdmin
    .from('hub_appointments')
    .select('id, status, appointment_kind')
    .eq('clinic_id', opts.clinicId)
    .eq('pet_id', opts.petId)
    .in('status', [...OPEN_APPOINTMENT_STATUSES])
    .in('appointment_kind', [...CLINICAL_QUEUE_APPOINTMENT_KINDS])
    .is('deleted_at', null)
    .limit(10);
  if (apptErr) throw new Error(apptErr.message);

  return pickOpenClinicalPresence({
    encounters: (encounters ?? []) as Array<{ id: string; status: string }>,
    appointments: (appointments ?? []) as Array<{
      id: string;
      status: string;
      appointment_kind: string | null;
    }>,
    excludeAppointmentId: opts.excludeAppointmentId,
    excludeEncounterId: opts.excludeEncounterId,
  });
}

function isActiveSurgeryRow(row: {
  status?: string | null;
  discharge_at?: string | null;
  clinical_outcome?: string | null;
}): boolean {
  const status = String(row.status ?? '');
  if (status === 'in_progress') return true;
  if (status === 'scheduled') return true;
  if (status === 'completed' && !row.discharge_at && row.clinical_outcome !== 'death') return true;
  return false;
}

async function findLinkedHospitalizationId(opts: {
  clinicId: string;
  petId: string | null;
  encounterId: string | null;
}): Promise<string | null> {
  const { supabaseAdmin } = await import('../../config/supabase.js');
  if (opts.encounterId) {
    const { data, error } = await supabaseAdmin
      .from('hub_hospitalizations')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .eq('hub_encounter_id', opts.encounterId)
      .eq('status', 'active')
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle();
    if (!error && data?.id) return data.id as string;
  }
  if (!opts.petId) return null;
  const { data, error } = await supabaseAdmin
    .from('hub_hospitalizations')
    .select('id')
    .eq('clinic_id', opts.clinicId)
    .eq('pet_id', opts.petId)
    .eq('status', 'active')
    .is('deleted_at', null)
    .limit(1)
    .maybeSingle();
  if (error || !data?.id) return null;
  return data.id as string;
}

async function findLinkedSurgeryId(opts: {
  clinicId: string;
  petId: string | null;
  encounterId: string | null;
  appointmentId: string | null;
}): Promise<string | null> {
  const { supabaseAdmin } = await import('../../config/supabase.js');
  const pick = (
    rows: Array<{
      id: string;
      status?: string | null;
      discharge_at?: string | null;
      clinical_outcome?: string | null;
      hub_encounter_id?: string | null;
      hub_appointment_id?: string | null;
    }>,
  ) => {
    const active = rows.filter((r) => isActiveSurgeryRow(r));
    if (opts.encounterId) {
      const byEnc = active.find((r) => r.hub_encounter_id === opts.encounterId);
      if (byEnc) return byEnc.id;
    }
    if (opts.appointmentId) {
      const byAppt = active.find((r) => r.hub_appointment_id === opts.appointmentId);
      if (byAppt) return byAppt.id;
    }
    return active[0]?.id ?? null;
  };

  if (opts.encounterId) {
    const { data, error } = await supabaseAdmin
      .from('hub_surgeries')
      .select('id, status, discharge_at, clinical_outcome, hub_encounter_id, hub_appointment_id')
      .eq('clinic_id', opts.clinicId)
      .eq('hub_encounter_id', opts.encounterId)
      .is('deleted_at', null)
      .limit(5);
    if (!error && data?.length) {
      const id = pick(data as Array<{
        id: string;
        status?: string | null;
        discharge_at?: string | null;
        clinical_outcome?: string | null;
        hub_encounter_id?: string | null;
        hub_appointment_id?: string | null;
      }>);
      if (id) return id;
    }
  }

  if (!opts.petId) return null;
  const { data, error } = await supabaseAdmin
    .from('hub_surgeries')
    .select('id, status, discharge_at, clinical_outcome, hub_encounter_id, hub_appointment_id')
    .eq('clinic_id', opts.clinicId)
    .eq('pet_id', opts.petId)
    .is('deleted_at', null)
    .limit(20);
  if (error || !data?.length) return null;
  return pick(
    data as Array<{
      id: string;
      status?: string | null;
      discharge_at?: string | null;
      clinical_outcome?: string | null;
      hub_encounter_id?: string | null;
      hub_appointment_id?: string | null;
    }>,
  );
}

async function encounterHasBilledPreventiveSafe(clinicId: string, encounterId: string): Promise<boolean> {
  try {
    const { encounterHasBilledPreventive } = await import('./hubPreventiveReversal.js');
    return await encounterHasBilledPreventive(clinicId, encounterId);
  } catch {
    return false;
  }
}

export async function describeOpenClinicalPresence(
  clinicId: string,
  presence: OpenClinicalPresence,
): Promise<OpenClinicalPresenceDetails> {
  const { supabaseAdmin } = await import('../../config/supabase.js');

  let petId: string | null = null;
  let hubAppointmentId: string | null = presence.kind === 'appointment' ? presence.id : null;
  let title: string | null = null;
  let startedAt: string | null = null;
  let canComplete = false;
  let canCancel = true;
  let cancelBlockReason: string | null = null;
  let completeBlockReason: string | null = COMPLETE_APPOINTMENT_ONLY;

  if (presence.kind === 'encounter') {
    const { data } = await supabaseAdmin
      .from('hub_encounters')
      .select(
        'id, pet_id, guardian_id, hub_appointment_id, chief_complaint, summary_notes, anamnesis, physical_exam, diagnosis, started_at, status',
      )
      .eq('id', presence.id)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    const enc = (data ?? null) as Record<string, unknown> | null;
    petId = (enc?.pet_id as string | null) ?? null;
    hubAppointmentId = (enc?.hub_appointment_id as string | null) ?? null;
    startedAt = (enc?.started_at as string | null) ?? null;
    title = (enc?.chief_complaint as string | null) ?? null;
    const hasIdentity = Boolean(enc?.pet_id && enc?.guardian_id);
    const hasContent = hasMinimumClinicalContent({
      chief_complaint: (enc?.chief_complaint as string | null) ?? null,
      summary_notes: (enc?.summary_notes as string | null) ?? null,
      anamnesis: enc?.anamnesis,
      physical_exam: enc?.physical_exam,
      diagnosis: enc?.diagnosis,
    });
    if (!hasIdentity) completeBlockReason = COMPLETE_NEEDS_IDENTITY;
    else if (!hasContent) completeBlockReason = COMPLETE_NEEDS_CONTENT;
    else completeBlockReason = null;
    canComplete = hasIdentity && hasContent;
  } else {
    const { data } = await supabaseAdmin
      .from('hub_appointments')
      .select('id, pet_id, title, starts_at, notes')
      .eq('id', presence.id)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    const appt = (data ?? null) as Record<string, unknown> | null;
    petId = (appt?.pet_id as string | null) ?? null;
    title = ((appt?.title as string | null) || (appt?.notes as string | null)) ?? null;
    startedAt = (appt?.starts_at as string | null) ?? null;
    canComplete = false;
    completeBlockReason = COMPLETE_APPOINTMENT_ONLY;
  }

  if (!title && hubAppointmentId) {
    const { data } = await supabaseAdmin
      .from('hub_appointments')
      .select('title, starts_at, notes')
      .eq('id', hubAppointmentId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    const appt = (data ?? null) as Record<string, unknown> | null;
    title = ((appt?.title as string | null) || (appt?.notes as string | null) || title) ?? null;
    if (!startedAt) startedAt = (appt?.starts_at as string | null) ?? null;
  }

  const linkedHospitalizationId = await findLinkedHospitalizationId({
    clinicId,
    petId,
    encounterId: presence.kind === 'encounter' ? presence.id : null,
  });
  const linkedSurgeryId = await findLinkedSurgeryId({
    clinicId,
    petId,
    encounterId: presence.kind === 'encounter' ? presence.id : null,
    appointmentId: hubAppointmentId,
  });

  if (linkedHospitalizationId) {
    canCancel = false;
    canComplete = false;
    cancelBlockReason = HOSPITALIZATION_CANCEL_BLOCK;
    completeBlockReason = HOSPITALIZATION_CANCEL_BLOCK;
  } else if (linkedSurgeryId) {
    canCancel = false;
    canComplete = false;
    cancelBlockReason = SURGERY_CANCEL_BLOCK;
    completeBlockReason = SURGERY_CANCEL_BLOCK;
  } else if (presence.kind === 'encounter' && (await encounterHasBilledPreventiveSafe(clinicId, presence.id))) {
    canCancel = false;
    cancelBlockReason = PREVENTIVE_BILLED_CANCEL_BLOCK;
  }

  return {
    ...presence,
    hub_appointment_id: hubAppointmentId,
    title,
    started_at: startedAt,
    linked_hospitalization_id: linkedHospitalizationId,
    linked_surgery_id: linkedSurgeryId,
    can_complete: canComplete,
    can_cancel: canCancel,
    cancel_block_reason: cancelBlockReason,
    complete_block_reason: completeBlockReason,
  };
}

export async function openClinicalPresenceConflictPayload(
  clinicId: string,
  presence: OpenClinicalPresence,
): Promise<OpenClinicalPresenceConflictPayload> {
  const details = await describeOpenClinicalPresence(clinicId, presence);
  return {
    error: PET_OPEN_CLINICAL_MSG,
    code: PET_OPEN_CLINICAL_CODE,
    open_kind: details.kind,
    open_id: details.id,
    open_status: details.status,
    hub_appointment_id: details.hub_appointment_id,
    title: details.title,
    started_at: details.started_at,
    linked_hospitalization_id: details.linked_hospitalization_id,
    linked_surgery_id: details.linked_surgery_id,
    can_complete: details.can_complete,
    can_cancel: details.can_cancel,
    cancel_block_reason: details.cancel_block_reason,
    complete_block_reason: details.complete_block_reason,
  };
}

export async function findEncounterCancelBlockReason(opts: {
  clinicId: string;
  encounterId: string;
  petId: string | null;
}): Promise<string | null> {
  const hospitalizationId = await findLinkedHospitalizationId({
    clinicId: opts.clinicId,
    petId: opts.petId,
    encounterId: opts.encounterId,
  });
  if (hospitalizationId) return HOSPITALIZATION_CANCEL_BLOCK;
  const surgeryId = await findLinkedSurgeryId({
    clinicId: opts.clinicId,
    petId: opts.petId,
    encounterId: opts.encounterId,
    appointmentId: null,
  });
  if (surgeryId) return SURGERY_CANCEL_BLOCK;
  return null;
}
