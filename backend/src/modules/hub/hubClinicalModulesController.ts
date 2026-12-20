import type { Request, Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import { uploadHubClinicalFileToStorage } from '../../utils/hubClinicalFileUpload.js';
import {
  CLINICAL_ATTACHMENTS_MIGRATION_HINT,
  isMissingPostgrestRelation,
} from '../../utils/supabaseSchemaErrors.js';
import { streamPrescriptionPdf, streamValidatablePrescriptionPdf } from './hubPrescriptionPdf';
import { recordTimelineEvent } from './hubClinicalTimelineController';
import { reversePreventiveRecord, type PreventiveKind } from './hubPreventiveReversal';
import { ensureCaseAndAdmissionEncounter, CaseSelectionRequiredError, CaseReopenRequiredError } from './hubClinicalCasesController';
import {
  computeDocumentStatus,
  maskPublicToken,
  snapshotToPdfView,
  truncateContentHash,
} from './prescriptionValidation';
import {
  issueValidatablePrescriptionDocument,
  loadPrescriptionDocumentForPdf,
  recordPrescriptionDocumentEvent,
} from './prescriptionDocumentIssue';
import {
  assertClinicInventoryItem,
  assertClinicInventoryLot,
  createEncounterStockOut,
  stockQtyFromConsumption,
  validateLotStockForOut,
} from './hubInventoryStockUtils.js';

import { applyClinicalFlagUpsert, resolveProfileSource } from './hubPetHealthProfile';
import {
  isAppointmentTerminalCancelled,
  syncOpenComandasAfterEncounterChargeableChange,
  syncOpenComandasAfterEncounterCompleted,
} from './hubComandasController';
import { insertSurgeryServicesBatch } from './hubClinicalBillableServicesController';
import { advanceLinkedAppointmentOnSurgeryStart } from './hubSurgeryFromAppointment';
import {
  insertLinkedClinicalAppointment,
  rescheduleLinkedAppointment,
  setLinkedAppointmentStatus,
} from './hubClinicalAppointmentMirror';
import {
  listPayablesForSurgery,
  stripTeamFinancialFields,
  syncSurgeryTeamPayables,
} from './hubPayablesService';
import { roundMoney2 } from './hubVariablePrice';
import { resolveHospitalizationEventsId } from './hospitalizationRequestIds';
import {
  clinicalDeathPayloadSchema,
  registerPetDeath,
  type PetDeathPendingCounts,
} from './petDeathService';
import {
  assertCaseInClinic,
  assertEncounterInClinic,
  assertGuardianInClinic,
  assertGuardianLinkedToPet,
  assertHospitalBedInClinic,
  assertPetInClinic,
  assertStaffInClinic,
  assertUnitInClinic,
} from './hubTenantAsserts';

const uuidStr = z.string().uuid();

const surgeryServiceInputSchema = z.object({
  hub_service_type_id: uuidStr,
  unit_amount: z.number().min(0).optional().nullable(),
  quantity: z.number().positive().optional().default(1),
  billing_mode: z.enum(['charge', 'included']).optional().default('charge'),
  notes: z.string().trim().max(2000).optional().nullable(),
});

// ── Pet clinical flags ───────────────────────────────────────────────────────

const flagKeySchema = z.enum(['allergy', 'cardiac', 'aggressive', 'diabetic', 'epileptic', 'other']);

export const listHubPetClinicalFlags = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  const pet_id = uuidStr.safeParse(req.query.pet_id);
  if (!clinic_id.success || !pet_id.success) {
    return res.status(400).json({ error: 'clinic_id e pet_id obrigatórios' });
  }
  const { data, error } = await supabaseAdmin
    .from('hub_pet_clinical_flags')
    .select('*')
    .eq('clinic_id', clinic_id.data)
    .eq('pet_id', pet_id.data)
    .eq('active', true)
    .is('deleted_at', null)
    .order('flag_key');
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ flags: data ?? [] });
};

export const upsertHubPetClinicalFlag = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      pet_id: uuidStr,
      flag_key: flagKeySchema,
      label: z.string().trim().min(1).max(120),
      notes: z.string().trim().max(2000).optional().nullable(),
      active: z.boolean().optional(),
      profile_source: z.enum(['wizard', 'clinic', 'grooming', 'boarding', 'pets_form']).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;
  try {
    const result = await applyClinicalFlagUpsert({
      clinicId: b.clinic_id,
      petId: b.pet_id,
      flagKey: b.flag_key,
      label: b.label,
      notes: b.notes ?? null,
      active: b.active,
      source: resolveProfileSource(b.profile_source),
      actorUserId: req.user?.id ?? null,
    });
    if (result.created) return res.status(201).json({ flag: result.flag, noop: false });
    return res.json({ flag: result.flag, noop: result.noop });
  } catch (e: unknown) {
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao salvar alerta clínico' });
  }
};

// ── Encounter events (evolução) ─────────────────────────────────────────────

export const listHubEncounterEvents = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  const pet_id = uuidStr.safeParse(req.query.pet_id);
  if (!clinic_id.success || !pet_id.success) {
    return res.status(400).json({ error: 'clinic_id e pet_id obrigatórios' });
  }
  const { data, error } = await supabaseAdmin
    .from('hub_encounter_events')
    .select('*')
    .eq('clinic_id', clinic_id.data)
    .eq('pet_id', pet_id.data)
    .is('deleted_at', null)
    .order('event_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ events: data ?? [] });
};

export const createHubEncounterEvent = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      pet_id: uuidStr,
      hub_encounter_id: uuidStr.optional().nullable(),
      event_type: z
        .enum(['consultation', 'return_visit', 'hospitalization', 'surgery', 'vaccination', 'exam', 'note'])
        .optional(),
      title: z.string().trim().min(1).max(200),
      body: z.string().trim().max(8000).optional().nullable(),
      event_at: z.string().datetime({ offset: true }).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;
  const { data, error } = await supabaseAdmin
    .from('hub_encounter_events')
    .insert({
      clinic_id: b.clinic_id,
      pet_id: b.pet_id,
      hub_encounter_id: b.hub_encounter_id ?? null,
      event_type: b.event_type ?? 'note',
      title: b.title,
      body: b.body ?? null,
      event_at: b.event_at ?? new Date().toISOString(),
    })
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: error.message });
  return res.status(201).json({ event: data });
};

// ── Prescriptions ───────────────────────────────────────────────────────────

const prescriptionItemInputSchema = z.object({
  medication_name: z.string().trim().min(1).max(200),
  presentation: z.string().trim().max(200).optional().nullable(),
  concentration: z.string().trim().max(200).optional().nullable(),
  quantity: z.string().trim().max(200).optional().nullable(),
  posology: z.string().trim().max(2000).optional().nullable(),
  dosage: z.string().trim().max(200).optional().nullable(),
  frequency: z.string().trim().max(2000).optional().nullable(),
  duration: z.string().trim().max(200).optional().nullable(),
  instructions: z.string().trim().max(2000).optional().nullable(),
  hub_inventory_item_id: uuidStr.optional().nullable(),
  administration: z.enum(['home_use', 'administered_in_clinic']).optional().default('home_use'),
  use_route: z.string().trim().max(200).optional().nullable(),
  medication_kind: z.enum(['veterinary', 'human']).optional().default('veterinary'),
});

function mapPrescriptionItemInsert(prescriptionId: string, it: z.infer<typeof prescriptionItemInputSchema>, orderIndex: number) {
  return {
    prescription_id: prescriptionId,
    medication_name: it.medication_name,
    presentation: it.presentation ?? null,
    concentration: it.concentration ?? it.dosage ?? null,
    quantity: it.quantity ?? null,
    posology: it.posology ?? it.frequency ?? null,
    dosage: it.dosage ?? it.concentration ?? null,
    frequency: it.frequency ?? it.posology ?? null,
    duration: it.duration ?? null,
    instructions: it.instructions ?? null,
    hub_inventory_item_id: it.hub_inventory_item_id ?? null,
    administration: it.administration ?? 'home_use',
    use_route: it.use_route ?? null,
    medication_kind: it.medication_kind ?? 'veterinary',
    order_index: orderIndex,
  };
}

async function resolveEncounterGuardianId(
  encounterId: string | null | undefined,
  petId: string,
): Promise<string | null> {
  if (encounterId) {
    const { data: enc } = await supabaseAdmin
      .from('hub_encounters')
      .select('guardian_id')
      .eq('id', encounterId)
      .maybeSingle();
    if (enc?.guardian_id) return enc.guardian_id as string;
  }
  const { data: pgRow } = await supabaseAdmin
    .from('hub_pet_guardians')
    .select('guardian_id')
    .eq('pet_id', petId)
    .order('role', { ascending: true })
    .limit(1)
    .maybeSingle();
  return (pgRow?.guardian_id as string | null | undefined) ?? null;
}

async function fetchHubPrescriptionWithItems(
  prescriptionId: string,
): Promise<{ prescription: Record<string, unknown>; items: Record<string, unknown>[] } | null> {
  const { data: rx, error: rxErr } = await supabaseAdmin
    .from('hub_prescriptions')
    .select('*')
    .eq('id', prescriptionId)
    .is('deleted_at', null)
    .maybeSingle();
  if (rxErr || !rx) return null;
  const { data: its, error: itErr } = await supabaseAdmin
    .from('hub_prescription_items')
    .select('*')
    .eq('prescription_id', prescriptionId)
    .order('order_index');
  if (itErr) return null;
  return { prescription: rx as Record<string, unknown>, items: its ?? [] };
}

export const listHubPrescriptions = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
  let q = supabaseAdmin
    .from('hub_prescriptions')
    .select('*')
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .order('prescribed_at', { ascending: false })
    .limit(100);
  const pet_id = req.query.pet_id ? uuidStr.safeParse(req.query.pet_id) : null;
  if (pet_id?.success) q = q.eq('pet_id', pet_id.data);
  const rx_case_id = req.query.hub_case_id ? uuidStr.safeParse(req.query.hub_case_id) : null;
  if (rx_case_id?.success) q = q.eq('hub_case_id', rx_case_id.data);
  const rx_encounter_id = req.query.hub_encounter_id ? uuidStr.safeParse(req.query.hub_encounter_id) : null;
  if (rx_encounter_id?.success) q = q.eq('hub_encounter_id', rx_encounter_id.data);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  const ids = (data ?? []).map((p: { id: string }) => p.id);
  let items: Record<string, unknown>[] = [];
  if (ids.length) {
    const { data: rows } = await supabaseAdmin
      .from('hub_prescription_items')
      .select('*')
      .in('prescription_id', ids)
      .order('order_index');
    items = rows ?? [];
  }
  const byRx = new Map<string, Record<string, unknown>[]>();
  for (const it of items) {
    const pid = it.prescription_id as string;
    const arr = byRx.get(pid) ?? [];
    arr.push(it);
    byRx.set(pid, arr);
  }
  return res.json({
    prescriptions: (data ?? []).map((p: Record<string, unknown>) => ({
      ...p,
      items: byRx.get(p.id as string) ?? [],
    })),
  });
};

export const createHubPrescription = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      pet_id: uuidStr,
      hub_encounter_id: uuidStr.optional().nullable(),
      hub_case_id: uuidStr.optional().nullable(),
      hub_staff_member_id: uuidStr.optional().nullable(),
      notes: z.string().trim().max(4000).optional().nullable(),
      items: z.array(prescriptionItemInputSchema).min(1),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;

  if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
    return res.status(400).json({ error: 'Pet inválido' });
  }
  if (!(await assertCaseInClinic(b.clinic_id, b.hub_case_id, b.pet_id))) {
    return res.status(400).json({ error: 'Caso clínico inválido' });
  }
  if (!(await assertEncounterInClinic(b.clinic_id, b.hub_encounter_id, b.pet_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }
  if (!(await assertStaffInClinic(b.clinic_id, b.hub_staff_member_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }

  if (b.hub_case_id) {
    const { data: caseRow } = await supabaseAdmin
      .from('hub_clinical_cases')
      .select('id, status')
      .eq('id', b.hub_case_id)
      .eq('clinic_id', b.clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (!caseRow) return res.status(400).json({ error: 'Caso clínico inválido' });
    if (caseRow.status === 'cancelled') {
      return res.status(400).json({ error: 'Caso cancelado não pode receber receita. Abra um caso novo.' });
    }
  }

  /** Uma prescrição ativa/rascunho/emitida (mesmo dia) por atendimento: novos itens são anexados à existente. */
  if (b.hub_encounter_id) {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const { data: issuedList } = await supabaseAdmin
      .from('hub_prescriptions')
      .select('id, prescribed_at, created_at')
      .eq('hub_encounter_id', b.hub_encounter_id)
      .eq('clinic_id', b.clinic_id)
      .eq('pet_id', b.pet_id)
      .eq('status', 'issued')
      .is('deleted_at', null)
      .order('prescribed_at', { ascending: false })
      .limit(1);
    const issuedRow = issuedList?.[0] as
      | { id: string; prescribed_at?: string | null; created_at?: string | null }
      | undefined;
    if (issuedRow) {
      const anchor = issuedRow.prescribed_at || issuedRow.created_at;
      const rxDay = anchor
        ? new Date(anchor).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
        : today;
      if (rxDay !== today) {
        return res.status(409).json({
          error: 'Prescrição já emitida em outro dia; não é possível adicionar medicamentos',
        });
      }
    }

    const { data: existingList } = await supabaseAdmin
      .from('hub_prescriptions')
      .select('id')
      .eq('hub_encounter_id', b.hub_encounter_id)
      .eq('clinic_id', b.clinic_id)
      .eq('pet_id', b.pet_id)
      .in('status', issuedRow ? ['issued', 'draft', 'active'] : ['draft', 'active'])
      .is('deleted_at', null)
      .order('prescribed_at', { ascending: false })
      .limit(1);
    const existingId = (existingList?.[0]?.id as string | undefined) ?? issuedRow?.id;
    if (existingId) {
      const { data: maxRow } = await supabaseAdmin
        .from('hub_prescription_items')
        .select('order_index')
        .eq('prescription_id', existingId)
        .order('order_index', { ascending: false })
        .limit(1)
        .maybeSingle();
      const baseOrder = typeof maxRow?.order_index === 'number' ? maxRow.order_index + 1 : 0;
      const insertItems = b.items.map((it, i) => mapPrescriptionItemInsert(existingId, it, baseOrder + i));
      const { error: itemsErr } = await supabaseAdmin.from('hub_prescription_items').insert(insertItems);
      if (itemsErr) return res.status(500).json({ error: itemsErr.message });
      if (b.hub_staff_member_id) {
        await supabaseAdmin
          .from('hub_prescriptions')
          .update({ hub_staff_member_id: b.hub_staff_member_id })
          .eq('id', existingId);
      }
      void recordTimelineEvent({
        clinic_id: b.clinic_id,
        pet_id: b.pet_id,
        hub_case_id: b.hub_case_id ?? null,
        hub_encounter_id: b.hub_encounter_id,
        event_type: 'note',
        ref_type: 'prescription',
        ref_id: existingId,
        title: `Itens adicionados à prescrição (${b.items.length})`,
        body: b.items.map((it) => it.medication_name).join(', '),
        created_by: b.hub_staff_member_id ?? null,
      });
      const full = await fetchHubPrescriptionWithItems(existingId);
      if (!full) return res.status(500).json({ error: 'Erro ao recarregar prescrição' });
      return res.status(200).json({
        prescription: { ...full.prescription, items: full.items },
        merged_into_existing: true,
      });
    }
  }

  const guardianId = await resolveEncounterGuardianId(b.hub_encounter_id ?? null, b.pet_id);

  const { data: rx, error: rxErr } = await supabaseAdmin
    .from('hub_prescriptions')
    .insert({
      clinic_id: b.clinic_id,
      pet_id: b.pet_id,
      hub_encounter_id: b.hub_encounter_id ?? null,
      hub_case_id: b.hub_case_id ?? null,
      hub_staff_member_id: b.hub_staff_member_id ?? null,
      guardian_id: guardianId,
      notes: b.notes ?? null,
      status: 'active',
    })
    .select('*')
    .single();
  if (rxErr) return res.status(500).json({ error: rxErr.message });
  const insertItems = b.items.map((it, i) => mapPrescriptionItemInsert((rx as { id: string }).id, it, i));
  const { error: itemsErr } = await supabaseAdmin.from('hub_prescription_items').insert(insertItems);
  if (itemsErr) return res.status(500).json({ error: itemsErr.message });

  void recordTimelineEvent({
    clinic_id: b.clinic_id,
    pet_id: b.pet_id,
    hub_case_id: b.hub_case_id ?? null,
    hub_encounter_id: b.hub_encounter_id ?? null,
    event_type: 'prescription_issued',
    ref_type: 'prescription',
    ref_id: (rx as { id: string }).id,
    title: `Prescrição emitida (${b.items.length} item${b.items.length > 1 ? 's' : ''})`,
    body: b.items.map((it) => it.medication_name).join(', '),
    created_by: b.hub_staff_member_id ?? null,
  });

  const full = await fetchHubPrescriptionWithItems((rx as { id: string }).id);
  if (!full) return res.status(500).json({ error: 'Erro ao recarregar prescrição' });
  return res.status(201).json({ prescription: { ...full.prescription, items: full.items } });
};

export const patchHubPrescription = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const parsed = z
    .object({
      clinic_id: uuidStr,
      notes: z.string().trim().max(4000).optional().nullable(),
      hub_staff_member_id: uuidStr.optional().nullable(),
      /** Vínculo clínico posterior (permitido mesmo após emissão). */
      hub_case_id: uuidStr.optional().nullable(),
      hub_encounter_id: uuidStr.optional().nullable(),
      items: z.array(prescriptionItemInputSchema).min(1).optional(),
    })
    .safeParse(req.body);
  if (!id.success) return res.status(400).json({ error: id.error.flatten() });
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;
  const hasContentEdit = b.notes !== undefined || b.items !== undefined || b.hub_staff_member_id !== undefined;
  const hasLinkEdit = b.hub_case_id !== undefined || b.hub_encounter_id !== undefined;
  if (!hasContentEdit && !hasLinkEdit) {
    return res.status(400).json({
      error: 'Informe items, notes, hub_staff_member_id e/ou vínculo (hub_case_id / hub_encounter_id)',
    });
  }

  const { data: rx, error: rxErr } = await supabaseAdmin
    .from('hub_prescriptions')
    .select('id, status, clinic_id, pet_id, prescribed_at, created_at')
    .eq('id', id.data)
    .eq('clinic_id', b.clinic_id)
    .is('deleted_at', null)
    .maybeSingle();
  if (rxErr) return res.status(500).json({ error: rxErr.message });
  if (!rx) return res.status(404).json({ error: 'Prescrição não encontrada' });
  if (rx.status === 'cancelled') return res.status(409).json({ error: 'Prescrição cancelada não pode ser editada' });
  if (hasContentEdit) {
    const anchor = (rx.prescribed_at as string | null) || (rx.created_at as string | null);
    const rxDay = anchor
      ? new Date(anchor).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
      : new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    if (rxDay !== today) {
      return res.status(409).json({
        error: 'Edição de conteúdo disponível apenas no dia da receita (vínculo a caso/atendimento ainda é permitido)',
      });
    }
  }

  if (b.hub_case_id) {
    const { data: caseRow } = await supabaseAdmin
      .from('hub_clinical_cases')
      .select('id, pet_id, status')
      .eq('id', b.hub_case_id)
      .eq('clinic_id', b.clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (!caseRow) return res.status(400).json({ error: 'Caso clínico inválido' });
    if (caseRow.pet_id !== rx.pet_id) {
      return res.status(400).json({ error: 'Caso clínico não pertence a este pet' });
    }
    if (caseRow.status === 'cancelled') {
      return res.status(400).json({ error: 'Caso cancelado não pode receber receita. Abra um caso novo.' });
    }
  }

  if (b.hub_encounter_id) {
    const { data: encRow } = await supabaseAdmin
      .from('hub_encounters')
      .select('id, pet_id, hub_case_id')
      .eq('id', b.hub_encounter_id)
      .eq('clinic_id', b.clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (!encRow) return res.status(400).json({ error: 'Atendimento inválido' });
    if (encRow.pet_id !== rx.pet_id) {
      return res.status(400).json({ error: 'Atendimento não pertence a este pet' });
    }
  }

  const rowUpdates: Record<string, unknown> = {};
  if (b.notes !== undefined) rowUpdates.notes = b.notes;
  if (b.hub_staff_member_id !== undefined) rowUpdates.hub_staff_member_id = b.hub_staff_member_id;
  if (b.hub_case_id !== undefined) rowUpdates.hub_case_id = b.hub_case_id;
  if (b.hub_encounter_id !== undefined) {
    rowUpdates.hub_encounter_id = b.hub_encounter_id;
    if (b.hub_case_id === undefined && b.hub_encounter_id) {
      const { data: encCase } = await supabaseAdmin
        .from('hub_encounters')
        .select('hub_case_id')
        .eq('id', b.hub_encounter_id)
        .maybeSingle();
      if (encCase?.hub_case_id) rowUpdates.hub_case_id = encCase.hub_case_id;
    }
  }

  if (b.items) {
    const { error: delErr } = await supabaseAdmin.from('hub_prescription_items').delete().eq('prescription_id', id.data);
    if (delErr) return res.status(500).json({ error: delErr.message });
    const insertRows = b.items.map((it, i) => mapPrescriptionItemInsert(id.data, it, i));
    const { error: insErr } = await supabaseAdmin.from('hub_prescription_items').insert(insertRows);
    if (insErr) return res.status(500).json({ error: insErr.message });
  }

  if (Object.keys(rowUpdates).length > 0) {
    const { error: upErr } = await supabaseAdmin.from('hub_prescriptions').update(rowUpdates).eq('id', id.data);
    if (upErr) return res.status(500).json({ error: upErr.message });
  } else if (b.items) {
    const { error: touchErr } = await supabaseAdmin
      .from('hub_prescriptions')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', id.data);
    if (touchErr) return res.status(500).json({ error: touchErr.message });
  }

  const full = await fetchHubPrescriptionWithItems(id.data);
  if (!full) return res.status(500).json({ error: 'Erro ao recarregar prescrição' });
  return res.json({ prescription: { ...full.prescription, items: full.items } });
};

export const issuePrescriptionDocument = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const parsed = z
    .object({
      clinic_id: uuidStr,
      issued_by: uuidStr.optional().nullable(),
    })
    .safeParse(req.body);
  if (!id.success || !parsed.success) return res.status(400).json({ error: 'Parâmetros inválidos' });
  const { clinic_id, issued_by } = parsed.data;

  const actorUserId = (req as Request & { user?: { id?: string } }).user?.id ?? null;
  const issued = await issueValidatablePrescriptionDocument({
    prescriptionId: id.data,
    clinicId: clinic_id,
    issuedBy: issued_by ?? null,
    actorUserId,
  });

  if (!issued.ok) return res.status(issued.status).json({ error: issued.error });

  return res.status(201).json({
    document: issued.result.document,
    snapshot: issued.result.snapshot,
    public_url: issued.result.public_url,
    content_hash_short: issued.result.content_hash_short,
  });
};

export const listPrescriptionDocuments = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!id.success || !clinic_id.success) return res.status(400).json({ error: 'id e clinic_id obrigatórios' });

  const { data, error } = await supabaseAdmin
    .from('hub_prescription_documents')
    .select(
      'id, prescription_id, version_no, pdf_path, issued_by, issued_at, signature_status, created_at, validation_code, public_token, document_status, content_hash, expires_at, revoked_at, validation_url, snapshot',
    )
    .eq('prescription_id', id.data)
    .eq('clinic_id', clinic_id.data)
    .order('version_no', { ascending: false });

  if (error) return res.status(500).json({ error: error.message });

  const rows = (data ?? []) as Record<string, unknown>[];
  const staffIds = [...new Set(rows.map((r) => r.issued_by as string).filter(Boolean))];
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

  const enriched = rows.map((r) => {
    const status = computeDocumentStatus({
      revoked_at: r.revoked_at as string | null,
      expires_at: r.expires_at as string | null,
    });
    const contentHash = r.content_hash as string | null;
    const publicToken = r.public_token as string | null;
    return {
      ...r,
      document_status: status,
      public_token: undefined,
      public_token_masked: publicToken ? maskPublicToken(publicToken) : null,
      content_hash_short: contentHash ? truncateContentHash(contentHash) : null,
      issued_by_member: staffMap.get(r.issued_by as string) ?? null,
    };
  });

  return res.json({ documents: enriched });
};

export const revokePrescriptionDocument = async (req: Request, res: Response) => {
  const prescriptionId = uuidStr.safeParse(req.params.id);
  const docId = uuidStr.safeParse(req.params.docId);
  const parsed = z
    .object({
      clinic_id: uuidStr,
      reason: z.string().trim().min(10).max(500),
      revoked_by: uuidStr.optional().nullable(),
    })
    .strict()
    .safeParse(req.body);
  if (!prescriptionId.success || !docId.success || !parsed.success) {
    return res.status(400).json({ error: 'Parâmetros inválidos', details: parsed.success ? undefined : parsed.error.flatten() });
  }
  const { clinic_id, reason, revoked_by } = parsed.data;

  const { data: rx, error: rxErr } = await supabaseAdmin
    .from('hub_prescriptions')
    .select('id, clinic_id, pet_id, hub_case_id, hub_encounter_id')
    .eq('id', prescriptionId.data)
    .eq('clinic_id', clinic_id)
    .is('deleted_at', null)
    .maybeSingle();
  if (rxErr) return res.status(500).json({ error: rxErr.message });
  if (!rx) return res.status(404).json({ error: 'Prescrição não encontrada' });

  const { data: doc, error: docErr } = await supabaseAdmin
    .from('hub_prescription_documents')
    .select('id, clinic_id, prescription_id, version_no, validation_code, revoked_at, expires_at, document_status')
    .eq('id', docId.data)
    .eq('prescription_id', prescriptionId.data)
    .eq('clinic_id', clinic_id)
    .maybeSingle();
  if (docErr) return res.status(500).json({ error: docErr.message });
  if (!doc) return res.status(404).json({ error: 'Documento não encontrado' });
  if (doc.revoked_at) return res.status(409).json({ error: 'Receita já revogada' });

  const status = computeDocumentStatus({
    revoked_at: null,
    expires_at: doc.expires_at as string | null,
  });
  if (status === 'revoked') {
    return res.status(409).json({ error: 'Receita já revogada' });
  }

  const now = new Date().toISOString();
  const actorUserId = (req as Request & { user?: { id?: string } }).user?.id ?? null;

  const { data: updated, error: upErr } = await supabaseAdmin
    .from('hub_prescription_documents')
    .update({
      revoked_at: now,
      revoked_by: revoked_by ?? null,
      revoke_reason: reason,
      document_status: 'revoked',
    })
    .eq('id', docId.data)
    .select(
      'id, prescription_id, version_no, validation_code, document_status, issued_at, expires_at, revoked_at, validation_url, content_hash',
    )
    .single();
  if (upErr || !updated) return res.status(500).json({ error: upErr?.message || 'Erro ao revogar receita' });

  await recordPrescriptionDocumentEvent({
    clinic_id,
    document_id: docId.data,
    event_type: 'revoked',
    actor_user_id: actorUserId,
    metadata: { reason },
  });

  void recordTimelineEvent({
    clinic_id,
    pet_id: rx.pet_id as string,
    hub_case_id: (rx.hub_case_id as string | null) ?? null,
    hub_encounter_id: (rx.hub_encounter_id as string | null) ?? null,
    event_type: 'note',
    ref_type: 'prescription_document',
    ref_id: docId.data,
    title: `Receita validável revogada (v${doc.version_no})`,
    body: `${doc.validation_code ?? '—'} · ${reason}`,
    created_by: revoked_by ?? null,
  });

  const contentHash = updated.content_hash as string | null;
  return res.json({
    document: {
      ...updated,
      document_status: 'revoked' as const,
      content_hash_short: contentHash ? truncateContentHash(contentHash) : null,
    },
  });
};

export const getHubPrescriptionPdf = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  const document_id = req.query.document_id ? uuidStr.safeParse(req.query.document_id) : null;
  if (!id.success || !clinic_id.success) return res.status(400).json({ error: 'id e clinic_id obrigatórios' });

  if (document_id?.success) {
    const loaded = await loadPrescriptionDocumentForPdf(id.data, clinic_id.data, document_id.data);
    if (!loaded.ok) return res.status(loaded.status).json({ error: loaded.error });

    const actorUserId = (req as Request & { user?: { id?: string } }).user?.id ?? null;
    void recordPrescriptionDocumentEvent({
      clinic_id: clinic_id.data,
      document_id: document_id.data,
      event_type: 'pdf_downloaded',
      actor_user_id: actorUserId,
    });

    const pdfView = snapshotToPdfView(loaded.snapshot, {
      expires_at: loaded.validation.expires_at,
    });
    await streamValidatablePrescriptionPdf(res, pdfView, loaded.validation);
    return;
  }

  const { data: rx, error } = await supabaseAdmin
    .from('hub_prescriptions')
    .select(
      `
      *,
      clinic:clinics(name, phone, email, address, city, state, photo_url),
      pet:hub_pets(name, species, breed, birth_date),
      staff:hub_staff_members(full_name, crmv, crmv_uf, signature_image_url, stamp_image_url)
    `
    )
    .eq('id', id.data)
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!rx) return res.status(404).json({ error: 'Prescrição não encontrada' });

  const [{ data: items, error: itemsErr }, { data: petGuardian }] = await Promise.all([
    supabaseAdmin
      .from('hub_prescription_items')
      .select('*')
      .eq('prescription_id', id.data)
      .order('order_index'),
    supabaseAdmin
      .from('hub_pet_guardians')
      .select(
        'guardian:hub_guardians(full_name, phone, tax_id, id_doc_number, street, street_number, district, city, state, postal_code)',
      )
      .eq('pet_id', rx.pet_id)
      .order('role', { ascending: true })
      .limit(1),
  ]);
  if (itemsErr) return res.status(500).json({ error: itemsErr.message });

  const guardianEmbed = petGuardian?.[0]?.guardian ?? null;
  await streamPrescriptionPdf(res, { ...rx, items: items ?? [], guardian: guardianEmbed });
};

// ── Vaccinations ────────────────────────────────────────────────────────────

export const listHubVaccinations = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
  let q = supabaseAdmin
    .from('hub_vaccination_records')
    .select('*')
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .order('administered_at', { ascending: false });
  const pet_id = req.query.pet_id ? uuidStr.safeParse(req.query.pet_id) : null;
  if (pet_id?.success) q = q.eq('pet_id', pet_id.data);
  const hub_case_id = req.query.hub_case_id ? uuidStr.safeParse(req.query.hub_case_id) : null;
  if (hub_case_id?.success) q = q.eq('hub_case_id', hub_case_id.data);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ vaccinations: data ?? [] });
};

export const createHubVaccination = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      pet_id: uuidStr,
      hub_encounter_id: uuidStr.optional().nullable(),
      hub_case_id: uuidStr.optional().nullable(),
      vaccine_name: z.string().trim().min(1).max(200),
      batch_number: z.string().trim().max(120).optional().nullable(),
      administered_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      next_dose_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      hub_staff_member_id: uuidStr.optional().nullable(),
      notes: z.string().trim().max(2000).optional().nullable(),
      // Fase 6
      source: z.enum(['in_clinic', 'external']).optional().default('in_clinic'),
      manufacturer: z.string().trim().max(200).optional().nullable(),
      hub_inventory_item_id: uuidStr.optional().nullable(),
      hub_inventory_lot_id: uuidStr.optional().nullable(),
      expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;

  if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
    return res.status(400).json({ error: 'Pet inválido' });
  }
  if (!(await assertEncounterInClinic(b.clinic_id, b.hub_encounter_id, b.pet_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }
  if (!(await assertCaseInClinic(b.clinic_id, b.hub_case_id, b.pet_id))) {
    return res.status(400).json({ error: 'Caso clínico inválido' });
  }
  if (!(await assertStaffInClinic(b.clinic_id, b.hub_staff_member_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }

  let inventoryItem: Awaited<ReturnType<typeof assertClinicInventoryItem>> = null;
  let inventoryLot: Awaited<ReturnType<typeof assertClinicInventoryLot>> = null;
  let priceSnapshot: number | null = null;

  // Aplicação na clínica sempre baixa estoque: item e lote são obrigatórios (carteirinha = source external).
  if (b.source === 'in_clinic' && !b.hub_inventory_item_id) {
    return res.status(400).json({
      error: 'Selecione a vacina do estoque para registrar a aplicação na clínica (ou use Carteirinha).',
    });
  }

  if (b.source === 'in_clinic' && b.hub_inventory_item_id) {
    if (!b.hub_inventory_lot_id) {
      return res.status(400).json({ error: 'Selecione o lote da vacina no estoque.' });
    }
    inventoryItem = await assertClinicInventoryItem(b.clinic_id, b.hub_inventory_item_id);
    if (!inventoryItem || !inventoryItem.active) {
      return res.status(400).json({ error: 'Item de estoque de vacina inválido ou inativo.' });
    }
    priceSnapshot = Number(inventoryItem.sale_amount);
    // Item do estoque exige lote: baixa 1 un. e evita faturar sem movimento de estoque.
    inventoryLot = await assertClinicInventoryLot(b.clinic_id, b.hub_inventory_lot_id);
    if (!inventoryLot || inventoryLot.item_id !== b.hub_inventory_item_id) {
      return res.status(400).json({ error: 'Lote inválido para o item de vacina selecionado.' });
    }
    const stockErr = await validateLotStockForOut(
      b.clinic_id,
      b.hub_inventory_item_id,
      b.hub_inventory_lot_id,
      1,
    );
    if (stockErr) return res.status(400).json({ error: stockErr });
  }

  const batchNumber =
    b.batch_number?.trim() ||
    (inventoryLot?.lot_code?.trim() ? inventoryLot.lot_code.trim() : null);
  const expiryDate = b.expiry_date ?? inventoryLot?.expiry_date ?? null;

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('hub_vaccination_records')
    .insert({
      clinic_id: b.clinic_id,
      pet_id: b.pet_id,
      hub_encounter_id: b.hub_encounter_id ?? null,
      hub_case_id: b.hub_case_id ?? null,
      vaccine_name: b.vaccine_name,
      batch_number: batchNumber,
      administered_at: b.administered_at,
      next_dose_at: b.next_dose_at ?? null,
      hub_staff_member_id: b.hub_staff_member_id ?? null,
      notes: b.notes ?? null,
      source: b.source,
      manufacturer: b.manufacturer ?? null,
      hub_inventory_item_id: b.hub_inventory_item_id ?? null,
      hub_inventory_lot_id: b.hub_inventory_lot_id ?? null,
      expiry_date: expiryDate,
      price: priceSnapshot,
      stock_movement_id: null,
    })
    .select('*')
    .single();
  if (insertErr || !inserted) return res.status(500).json({ error: insertErr?.message || 'Erro ao registrar vacinação.' });

  const vaccinationId = (inserted as { id: string }).id;
  let data: Record<string, unknown> = inserted as Record<string, unknown>;

  if (b.source === 'in_clinic' && b.hub_inventory_item_id && b.hub_inventory_lot_id) {
    const movement = await createEncounterStockOut({
      clinicId: b.clinic_id,
      itemId: b.hub_inventory_item_id,
      lotId: b.hub_inventory_lot_id,
      qty: 1,
      notes: `Vacina aplicada: ${b.vaccine_name}`,
      referenceType: 'vaccination',
      referenceId: vaccinationId,
      createdBy: (req as { user?: { id?: string } }).user?.id ?? null,
    });
    if ('error' in movement) {
      await supabaseAdmin.from('hub_vaccination_records').delete().eq('id', vaccinationId);
      return res.status(400).json({ error: movement.error });
    }
    const { data: updated, error: patchErr } = await supabaseAdmin
      .from('hub_vaccination_records')
      .update({ stock_movement_id: movement.id })
      .eq('id', vaccinationId)
      .select('*')
      .single();
    if (patchErr || !updated) {
      return res.status(500).json({ error: patchErr?.message || 'Erro ao vincular baixa de estoque.' });
    }
    data = updated as Record<string, unknown>;
  }

  void recordTimelineEvent({
    clinic_id: b.clinic_id,
    pet_id: b.pet_id,
    hub_case_id: b.hub_case_id ?? null,
    hub_encounter_id: b.hub_encounter_id ?? null,
    event_type: 'vaccination_applied',
    ref_type: 'vaccination',
    ref_id: (data as { id: string }).id,
    title: `Vacina aplicada: ${b.vaccine_name}`,
    body: b.next_dose_at ? `Próxima dose: ${b.next_dose_at}` : null,
    created_by: b.hub_staff_member_id ?? null,
  });

  if (b.hub_encounter_id && b.source === 'in_clinic') {
    // Reabre/cria comanda se o atendimento já foi concluído (aplicação registrada depois).
    void syncOpenComandasAfterEncounterChargeableChange(b.clinic_id, b.hub_encounter_id, {
      reopenClosed: true,
    });
  }

  return res.status(201).json({
    vaccination: data,
    billable: b.source === 'in_clinic' ? Number(priceSnapshot ?? 0) > 0 : false,
  });
};

/** POST /clinical/vaccinations/:id/reverse — estorna aplicação (estoque volta; 409 se faturada). */
export const reverseHubVaccination = async (req: Request, res: Response) => {
  return reversePreventiveHandler('vaccination', req, res);
};

/** POST /clinical/dewormings/:id/reverse — estorna aplicação (estoque volta; 409 se faturada). */
export const reverseHubDeworming = async (req: Request, res: Response) => {
  return reversePreventiveHandler('deworming', req, res);
};

async function reversePreventiveHandler(kind: PreventiveKind, req: Request, res: Response) {
  const headerIdem =
    (typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key']) ||
    (typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key']) ||
    undefined;
  const parsed = z
    .object({
      clinic_id: uuidStr,
      reason: z.string().trim().max(500).optional().nullable(),
      stock_disposition: z.enum(['entry_error', 'applied', 'unsellable']).optional().default('applied'),
      idempotency_key: uuidStr,
    })
    .safeParse({
      clinic_id: req.body?.clinic_id ?? req.query.clinic_id,
      reason: req.body?.reason,
      stock_disposition: req.body?.stock_disposition ?? req.query.stock_disposition,
      idempotency_key: req.body?.idempotency_key ?? req.query.idempotency_key ?? headerIdem,
    });
  const id = uuidStr.safeParse(req.params.id);
  if (!parsed.success || !id.success) {
    return res.status(400).json({
      error:
        'id, clinic_id e idempotency_key (UUID) obrigatórios; stock_disposition deve ser entry_error, applied ou unsellable.',
    });
  }
  try {
    const result = await reversePreventiveRecord({
      kind,
      clinicId: parsed.data.clinic_id,
      recordId: id.data,
      actorUserId: (req as { user?: { id?: string } }).user?.id ?? null,
      reason: parsed.data.reason ?? null,
      stockDisposition: parsed.data.stock_disposition,
      idempotencyKey: parsed.data.idempotency_key,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error, code: result.code });
    }
    return res.json({
      ok: true,
      replayed: Boolean(result.replayed),
      already_reversed: result.already_reversed,
      stock_disposition: result.stock_disposition,
      stock_restored: result.stock_restored,
      comanda_synced: result.comanda_synced,
    });
  } catch (e: unknown) {
    console.error('reversePreventiveHandler', kind, e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao estornar aplicação' });
  }
}

// ── Vermifugação clínica (estoque medication + cobrança sale_amount) ───────────

export const listHubDewormings = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
  let q = supabaseAdmin
    .from('hub_deworming_records')
    .select('*')
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .order('administered_at', { ascending: false });
  const pet_id = req.query.pet_id ? uuidStr.safeParse(req.query.pet_id) : null;
  if (pet_id?.success) q = q.eq('pet_id', pet_id.data);
  const hub_case_id = req.query.hub_case_id ? uuidStr.safeParse(req.query.hub_case_id) : null;
  if (hub_case_id?.success) q = q.eq('hub_case_id', hub_case_id.data);
  const hub_encounter_id = req.query.hub_encounter_id
    ? uuidStr.safeParse(req.query.hub_encounter_id)
    : null;
  if (hub_encounter_id?.success) q = q.eq('hub_encounter_id', hub_encounter_id.data);
  const { data, error } = await q;
  if (error) {
    if (isMissingPostgrestRelation(error)) {
      return res.json({ dewormings: [] });
    }
    return res.status(500).json({ error: error.message });
  }
  return res.json({ dewormings: data ?? [] });
};

export const createHubDeworming = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      pet_id: uuidStr,
      hub_encounter_id: uuidStr.optional().nullable(),
      hub_case_id: uuidStr.optional().nullable(),
      product_name: z.string().trim().min(1).max(200),
      batch_number: z.string().trim().max(120).optional().nullable(),
      administered_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      next_dose_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      hub_staff_member_id: uuidStr.optional().nullable(),
      notes: z.string().trim().max(2000).optional().nullable(),
      source: z.enum(['in_clinic', 'external']).optional().default('in_clinic'),
      hub_inventory_item_id: uuidStr.optional().nullable(),
      hub_inventory_lot_id: uuidStr.optional().nullable(),
      expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;

  if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
    return res.status(400).json({ error: 'Pet inválido' });
  }
  if (!(await assertEncounterInClinic(b.clinic_id, b.hub_encounter_id, b.pet_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }
  if (!(await assertCaseInClinic(b.clinic_id, b.hub_case_id, b.pet_id))) {
    return res.status(400).json({ error: 'Caso clínico inválido' });
  }
  if (!(await assertStaffInClinic(b.clinic_id, b.hub_staff_member_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }

  // Carteirinha/externo: apenas histórico (sem estoque, sem cobrança, sem comanda).
  if (b.source === 'external') {
    const { data: extInserted, error: extErr } = await supabaseAdmin
      .from('hub_deworming_records')
      .insert({
        clinic_id: b.clinic_id,
        pet_id: b.pet_id,
        hub_encounter_id: b.hub_encounter_id ?? null,
        hub_case_id: b.hub_case_id ?? null,
        product_name: b.product_name,
        batch_number: b.batch_number?.trim() || null,
        administered_at: b.administered_at,
        next_dose_at: b.next_dose_at ?? null,
        hub_staff_member_id: b.hub_staff_member_id ?? null,
        notes: b.notes ?? null,
        expiry_date: b.expiry_date ?? null,
        source: 'external',
        hub_inventory_item_id: null,
        hub_inventory_lot_id: null,
        price: null,
        stock_movement_id: null,
      })
      .select('*')
      .single();
    if (extErr || !extInserted) {
      if (isMissingPostgrestRelation(extErr)) {
        return res.status(503).json({ error: 'Tabela de vermifugação ainda não migrada neste ambiente.' });
      }
      return res.status(500).json({ error: extErr?.message || 'Erro ao registrar vermifugação.' });
    }
    void recordTimelineEvent({
      clinic_id: b.clinic_id,
      pet_id: b.pet_id,
      hub_case_id: b.hub_case_id ?? null,
      hub_encounter_id: b.hub_encounter_id ?? null,
      event_type: 'deworming_applied',
      ref_type: 'deworming',
      ref_id: (extInserted as { id: string }).id,
      title: `Vermífugo (carteirinha): ${b.product_name}`,
      body: b.next_dose_at ? `Próxima dose: ${b.next_dose_at}` : null,
      created_by: b.hub_staff_member_id ?? null,
    });
    return res.status(201).json({ deworming: extInserted, billable: false });
  }

  if (!b.hub_inventory_item_id || !b.hub_inventory_lot_id) {
    return res.status(400).json({
      error: 'Selecione o vermífugo e o lote do estoque para registrar a aplicação na clínica (ou use Carteirinha).',
    });
  }
  const inventoryItemId = b.hub_inventory_item_id;
  const inventoryLotId = b.hub_inventory_lot_id;

  const inventoryItem = await assertClinicInventoryItem(b.clinic_id, inventoryItemId);
  if (!inventoryItem || !inventoryItem.active) {
    return res.status(400).json({ error: 'Item de estoque inválido ou inativo.' });
  }
  if (String(inventoryItem.item_kind ?? '') !== 'medication') {
    return res.status(400).json({ error: 'Vermífugo deve ser um item de estoque do tipo medicamento.' });
  }

  const inventoryLot = await assertClinicInventoryLot(b.clinic_id, b.hub_inventory_lot_id);
  if (!inventoryLot || inventoryLot.item_id !== inventoryItemId) {
    return res.status(400).json({ error: 'Lote inválido para o vermífugo selecionado.' });
  }
  const stockErr = await validateLotStockForOut(
    b.clinic_id,
    inventoryItemId,
    inventoryLotId,
    1,
  );
  if (stockErr) return res.status(400).json({ error: stockErr });

  const batchNumber =
    b.batch_number?.trim() ||
    (inventoryLot.lot_code?.trim() ? inventoryLot.lot_code.trim() : null);
  const expiryDate = b.expiry_date ?? inventoryLot.expiry_date ?? null;
  const priceSnapshot = Number(inventoryItem.sale_amount);

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('hub_deworming_records')
    .insert({
      clinic_id: b.clinic_id,
      pet_id: b.pet_id,
      hub_encounter_id: b.hub_encounter_id ?? null,
      hub_case_id: b.hub_case_id ?? null,
      product_name: b.product_name,
      batch_number: batchNumber,
      administered_at: b.administered_at,
      next_dose_at: b.next_dose_at ?? null,
      hub_staff_member_id: b.hub_staff_member_id ?? null,
      notes: b.notes ?? null,
      hub_inventory_item_id: inventoryItemId,
      hub_inventory_lot_id: inventoryLotId,
      expiry_date: expiryDate,
      price: priceSnapshot,
      stock_movement_id: null,
    })
    .select('*')
    .single();
  if (insertErr || !inserted) {
    if (isMissingPostgrestRelation(insertErr)) {
      return res.status(503).json({ error: 'Tabela de vermifugação ainda não migrada neste ambiente.' });
    }
    return res.status(500).json({ error: insertErr?.message || 'Erro ao registrar vermifugação.' });
  }

  const dewormingId = (inserted as { id: string }).id;
  let data: Record<string, unknown> = inserted as Record<string, unknown>;

  const movement = await createEncounterStockOut({
    clinicId: b.clinic_id,
    itemId: inventoryItemId,
    lotId: inventoryLotId,
    qty: 1,
    notes: `Vermífugo aplicado: ${b.product_name}`,
    referenceType: 'deworming',
    referenceId: dewormingId,
    createdBy: (req as { user?: { id?: string } }).user?.id ?? null,
  });
  if ('error' in movement) {
    await supabaseAdmin.from('hub_deworming_records').delete().eq('id', dewormingId);
    return res.status(400).json({ error: movement.error });
  }
  const { data: updated, error: patchErr } = await supabaseAdmin
    .from('hub_deworming_records')
    .update({ stock_movement_id: movement.id })
    .eq('id', dewormingId)
    .select('*')
    .single();
  if (patchErr || !updated) {
    return res.status(500).json({ error: patchErr?.message || 'Erro ao vincular baixa de estoque.' });
  }
  data = updated as Record<string, unknown>;

  void recordTimelineEvent({
    clinic_id: b.clinic_id,
    pet_id: b.pet_id,
    hub_case_id: b.hub_case_id ?? null,
    hub_encounter_id: b.hub_encounter_id ?? null,
    event_type: 'deworming_applied',
    ref_type: 'deworming',
    ref_id: (data as { id: string }).id,
    title: `Vermífugo aplicado: ${b.product_name}`,
    body: b.next_dose_at ? `Próxima dose: ${b.next_dose_at}` : null,
    created_by: b.hub_staff_member_id ?? null,
  });

  if (b.hub_encounter_id) {
    // Reabre/cria comanda se o atendimento já foi concluído (aplicação registrada depois).
    void syncOpenComandasAfterEncounterChargeableChange(b.clinic_id, b.hub_encounter_id, {
      reopenClosed: true,
    });
  }

  return res.status(201).json({ deworming: data, billable: priceSnapshot > 0 });
};

// ── Medicação aplicada na consulta ────────────────────────────────────────────

export const listHubMedicationAdministrations = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
  let q = supabaseAdmin
    .from('hub_encounter_medication_administrations')
    .select('*')
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .order('administered_at', { ascending: false });
  const pet_id = req.query.pet_id ? uuidStr.safeParse(req.query.pet_id) : null;
  if (pet_id?.success) q = q.eq('pet_id', pet_id.data);
  const hub_encounter_id = req.query.hub_encounter_id ? uuidStr.safeParse(req.query.hub_encounter_id) : null;
  if (hub_encounter_id?.success) q = q.eq('hub_encounter_id', hub_encounter_id.data);
  const { data, error } = await q;
  if (error) {
    if (isMissingPostgrestRelation(error)) {
      return res.json({ administrations: [] });
    }
    return res.status(500).json({ error: error.message });
  }
  return res.json({ administrations: data ?? [] });
};

export const createHubMedicationAdministration = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      pet_id: uuidStr,
      hub_encounter_id: uuidStr,
      hub_case_id: uuidStr.optional().nullable(),
      hub_staff_member_id: uuidStr.optional().nullable(),
      hub_service_type_id: uuidStr,
      hub_inventory_item_id: uuidStr.optional().nullable(),
      hub_inventory_lot_id: uuidStr.optional().nullable(),
      medication_name: z.string().trim().max(200).optional().nullable(),
      dose: z.string().trim().max(200).optional().nullable(),
      use_route: z.string().trim().max(120).optional().nullable(),
      quantity: z.coerce.number().positive().max(999).optional().default(1),
      notes: z.string().trim().max(2000).optional().nullable(),
      confirm_stock_out: z.boolean().optional().default(false),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;

  if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
    return res.status(400).json({ error: 'Pet inválido' });
  }
  if (!(await assertEncounterInClinic(b.clinic_id, b.hub_encounter_id, b.pet_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }
  if (!(await assertCaseInClinic(b.clinic_id, b.hub_case_id, b.pet_id))) {
    return res.status(400).json({ error: 'Caso clínico inválido' });
  }
  if (!(await assertStaffInClinic(b.clinic_id, b.hub_staff_member_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }

  let service: Record<string, unknown> | null = null;
  {
    const first = await supabaseAdmin
      .from('hub_service_types')
      .select('id, clinic_id, name, sale_amount, active, deleted_at, is_encounter_application, service_group')
      .eq('id', b.hub_service_type_id)
      .maybeSingle();
    if (first.error && String(first.error.message || '').includes('is_encounter_application')) {
      return res.status(503).json({
        error:
          'Coluna is_encounter_application ausente. Aplique a migration 106_alter_hub_service_types_encounter_application.sql.',
      });
    }
    if (first.error || !first.data || first.data.clinic_id !== b.clinic_id || first.data.deleted_at) {
      return res.status(400).json({ error: 'Serviço inválido para esta clínica.' });
    }
    service = first.data as Record<string, unknown>;
  }
  if (service.active === false) {
    return res.status(400).json({ error: 'Este serviço está inativo.' });
  }
  const isApp = Boolean(service.is_encounter_application);
  if (!isApp) {
    return res.status(400).json({
      error:
        'Selecione um serviço marcado como «Aplicação na consulta» (cadastro em Serviços → Clínica).',
    });
  }

  const qtyConsumed = b.quantity ?? 1;
  let inventoryItem: Awaited<ReturnType<typeof assertClinicInventoryItem>> = null;
  let inventoryLot: Awaited<ReturnType<typeof assertClinicInventoryLot>> = null;
  let productPrice: number | null = null;
  let stockQty = qtyConsumed;
  let quantityUnit: string | null = null;

  if (b.hub_inventory_item_id) {
    if (!b.hub_inventory_lot_id) {
      return res.status(400).json({ error: 'Selecione o lote do medicamento no estoque.' });
    }
    if (!b.confirm_stock_out) {
      return res.status(400).json({ error: 'Confirme a baixa de estoque.' });
    }
    inventoryItem = await assertClinicInventoryItem(b.clinic_id, b.hub_inventory_item_id);
    if (!inventoryItem || !inventoryItem.active) {
      return res.status(400).json({ error: 'Medicamento do estoque inválido ou inativo.' });
    }
    inventoryLot = await assertClinicInventoryLot(b.clinic_id, b.hub_inventory_lot_id);
    if (!inventoryLot || inventoryLot.item_id !== b.hub_inventory_item_id) {
      return res.status(400).json({ error: 'Lote inválido para o medicamento selecionado.' });
    }
    const contentQty =
      inventoryItem.content_qty != null ? Number(inventoryItem.content_qty) : null;
    stockQty = stockQtyFromConsumption(qtyConsumed, contentQty);
    if (!Number.isFinite(stockQty) || stockQty <= 0) {
      return res.status(400).json({ error: 'Quantidade inválida para baixa de estoque.' });
    }
    quantityUnit =
      contentQty != null && contentQty > 0
        ? inventoryItem.content_unit?.trim() || null
        : inventoryItem.unit_label?.trim() || null;
    const stockErr = await validateLotStockForOut(
      b.clinic_id,
      b.hub_inventory_item_id,
      b.hub_inventory_lot_id,
      stockQty,
    );
    if (stockErr) return res.status(400).json({ error: stockErr });
    productPrice = Number(inventoryItem.sale_amount);
  }

  const medicationName =
    b.medication_name?.trim() ||
    inventoryItem?.name ||
    null;
  const batchNumber = inventoryLot?.lot_code?.trim() || null;
  const servicePrice = Number(service.sale_amount ?? 0);

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('hub_encounter_medication_administrations')
    .insert({
      clinic_id: b.clinic_id,
      pet_id: b.pet_id,
      hub_encounter_id: b.hub_encounter_id,
      hub_case_id: b.hub_case_id ?? null,
      hub_staff_member_id: b.hub_staff_member_id ?? null,
      hub_service_type_id: b.hub_service_type_id,
      service_name: String(service.name),
      service_price: servicePrice,
      hub_inventory_item_id: b.hub_inventory_item_id ?? null,
      hub_inventory_lot_id: b.hub_inventory_lot_id ?? null,
      medication_name: medicationName,
      batch_number: batchNumber,
      dose: b.dose ?? null,
      use_route: b.use_route ?? null,
      quantity: qtyConsumed,
      quantity_unit: quantityUnit,
      stock_qty: b.hub_inventory_item_id ? stockQty : null,
      product_price: productPrice,
      notes: b.notes ?? null,
      stock_movement_id: null,
    })
    .select('*')
    .single();
  if (insertErr || !inserted) {
    return res.status(500).json({ error: insertErr?.message || 'Erro ao registrar medicação.' });
  }

  const adminId = (inserted as { id: string }).id;
  let data: Record<string, unknown> = inserted as Record<string, unknown>;

  if (b.hub_inventory_item_id && b.hub_inventory_lot_id && inventoryItem) {
    const movement = await createEncounterStockOut({
      clinicId: b.clinic_id,
      itemId: b.hub_inventory_item_id,
      lotId: b.hub_inventory_lot_id,
      qty: stockQty,
      notes: `Medicação na consulta: ${medicationName || service.name}`,
      referenceType: 'medication_administration',
      referenceId: adminId,
      createdBy: (req as { user?: { id?: string } }).user?.id ?? null,
      contentQty: inventoryItem.content_qty != null ? Number(inventoryItem.content_qty) : null,
      contentUnit: inventoryItem.content_unit,
      itemName: inventoryItem.name,
      unitLabel: inventoryItem.unit_label,
    });
    if ('error' in movement) {
      await supabaseAdmin.from('hub_encounter_medication_administrations').delete().eq('id', adminId);
      return res.status(400).json({ error: movement.error });
    }
    const { data: updated, error: patchErr } = await supabaseAdmin
      .from('hub_encounter_medication_administrations')
      .update({ stock_movement_id: movement.id })
      .eq('id', adminId)
      .select('*')
      .single();
    if (patchErr || !updated) {
      return res.status(500).json({ error: patchErr?.message || 'Erro ao vincular baixa de estoque.' });
    }
    data = updated as Record<string, unknown>;
  }

  void recordTimelineEvent({
    clinic_id: b.clinic_id,
    pet_id: b.pet_id,
    hub_case_id: b.hub_case_id ?? null,
    hub_encounter_id: b.hub_encounter_id,
    event_type: 'note',
    ref_type: 'medication_administration',
    ref_id: adminId,
    title: `Medicação na consulta: ${medicationName || service.name}`,
    body: [b.dose, b.use_route, `Serviço: ${service.name}`].filter(Boolean).join(' · ') || null,
    created_by: b.hub_staff_member_id ?? null,
  });

  void syncOpenComandasAfterEncounterChargeableChange(b.clinic_id, b.hub_encounter_id);

  return res.status(201).json({ administration: data });
};

// ── Clinical attachments ──────────────────────────────────────────────────────

export const listHubClinicalAttachments = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
  let q = supabaseAdmin
    .from('hub_clinical_attachments')
    .select('*')
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .order('uploaded_at', { ascending: false });
  const pet_id = req.query.pet_id ? uuidStr.safeParse(req.query.pet_id) : null;
  const encounter_id = req.query.hub_encounter_id ? uuidStr.safeParse(req.query.hub_encounter_id) : null;
  if (pet_id?.success) q = q.eq('pet_id', pet_id.data);
  if (encounter_id?.success) q = q.eq('hub_encounter_id', encounter_id.data);
  const { data, error } = await q;
  if (error) {
    if (isMissingPostgrestRelation(error)) {
      return res.json({ attachments: [], schema_ready: false, migration_hint: CLINICAL_ATTACHMENTS_MIGRATION_HINT });
    }
    return res.status(500).json({ error: error.message });
  }
  return res.json({ attachments: data ?? [], schema_ready: true });
};

export const createHubClinicalAttachment = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      pet_id: uuidStr,
      hub_encounter_id: uuidStr.optional().nullable(),
      hub_exam_id: uuidStr.optional().nullable(),
      clinical_term_document_id: uuidStr.optional().nullable(),
      file_name: z.string().trim().min(1).max(255),
      storage_path: z.string().trim().min(1).max(500),
      mime_type: z.string().trim().max(120).optional().nullable(),
      file_size_bytes: z.number().int().optional().nullable(),
      title: z.string().trim().max(200).optional().nullable(),
      notes: z.string().trim().max(2000).optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;
  if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
    return res.status(400).json({ error: 'Pet inválido' });
  }
  if (!(await assertEncounterInClinic(b.clinic_id, b.hub_encounter_id, b.pet_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }
  const { data, error } = await supabaseAdmin.from('hub_clinical_attachments').insert(b).select('*').single();
  if (error) {
    if (isMissingPostgrestRelation(error)) {
      return res.status(503).json({ error: CLINICAL_ATTACHMENTS_MIGRATION_HINT });
    }
    return res.status(500).json({ error: error.message });
  }
  return res.status(201).json({ attachment: data });
};

const clinicalUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Apenas PDF, PNG, JPG ou WEBP são permitidos.'));
  },
}).single('file');

/** POST /api/hub/clinical/attachments/upload — multipart: file + clinic_id, pet_id, hub_encounter_id?, title? */
export const uploadHubClinicalAttachment = (req: Request, res: Response): void => {
  clinicalUpload(req, res, async (err: unknown) => {
    if (err) {
      const msg = err instanceof Error ? err.message : 'Erro no upload';
      return res.status(400).json({ error: msg });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Nenhum arquivo enviado (campo: file)' });
    }
    const parsed = z
      .object({
        clinic_id: uuidStr,
        pet_id: uuidStr,
        hub_encounter_id: uuidStr.optional().nullable(),
        hub_exam_id: uuidStr.optional().nullable(),
        clinical_term_document_id: uuidStr.optional().nullable(),
        title: z.string().trim().max(200).optional().nullable(),
        notes: z.string().trim().max(2000).optional().nullable(),
      })
      .safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const b = parsed.data;
    if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
      return res.status(400).json({ error: 'Pet inválido' });
    }
    if (!(await assertEncounterInClinic(b.clinic_id, b.hub_encounter_id, b.pet_id))) {
      return res.status(400).json({ error: 'Referência inválida' });
    }
    try {
      const { url, path } = await uploadHubClinicalFileToStorage(
        {
          buffer: req.file.buffer,
          originalname: req.file.originalname,
          mimetype: req.file.mimetype,
        },
        b.clinic_id,
        b.pet_id,
      );
      const insertRow: Record<string, unknown> = {
        clinic_id: b.clinic_id,
        pet_id: b.pet_id,
        hub_encounter_id: b.hub_encounter_id ?? null,
        hub_exam_id: b.hub_exam_id ?? null,
        file_name: req.file.originalname,
        storage_path: url,
        mime_type: req.file.mimetype,
        file_size_bytes: req.file.size,
        title: b.title ?? req.file.originalname,
        notes: b.notes ?? null,
      };
      if (b.clinical_term_document_id) {
        insertRow.clinical_term_document_id = b.clinical_term_document_id;
      }
      let { data, error } = await supabaseAdmin
        .from('hub_clinical_attachments')
        .insert(insertRow)
        .select('*')
        .single();
      if (error && /clinical_term_document_id|column/i.test(error.message) && b.clinical_term_document_id) {
        delete insertRow.clinical_term_document_id;
        ({ data, error } = await supabaseAdmin
          .from('hub_clinical_attachments')
          .insert(insertRow)
          .select('*')
          .single());
      }
      if (error) {
        if (isMissingPostgrestRelation(error)) {
          return res.status(503).json({ error: CLINICAL_ATTACHMENTS_MIGRATION_HINT });
        }
        return res.status(500).json({ error: error.message });
      }

      // Vincula comprovante ao documento de termo quando informado.
      if (data && b.clinical_term_document_id) {
        try {
          const { attachSignedProofToTermDocument } = await import('./clinicalTermDocumentIssue');
          await attachSignedProofToTermDocument({
            clinicId: b.clinic_id,
            documentId: b.clinical_term_document_id,
            attachmentId: (data as { id: string }).id,
            actorUserId: req.user?.id ?? null,
          });
        } catch {
          /* não bloqueia o upload se a migration 189 ainda não rodou */
        }
      }

      return res.status(201).json({ attachment: data });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Erro ao enviar anexo';
      return res.status(500).json({ error: msg });
    }
  });
};

// ── Hospital beds & hospitalizations ────────────────────────────────────────

export const listHubHospitalBeds = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
  let q = supabaseAdmin
    .from('hub_hospital_beds')
    .select('*')
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .order('code');
  const unit_id = req.query.unit_id ? uuidStr.safeParse(req.query.unit_id) : null;
  if (unit_id?.success) {
    q = q.or(`unit_id.eq.${unit_id.data},unit_id.is.null`);
  }
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ beds: data ?? [] });
};

export const createHubHospitalBed = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      unit_id: uuidStr.optional().nullable(),
      code: z.string().trim().min(1).max(40),
      label: z.string().trim().max(120).optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const bedBody = parsed.data;
  if (!(await assertUnitInClinic(bedBody.clinic_id, bedBody.unit_id))) {
    return res.status(400).json({ error: 'Unidade inválida' });
  }
  const { data, error } = await supabaseAdmin.from('hub_hospital_beds').insert(bedBody).select('*').single();
  if (error) {
    if (error.code === '23505' || error.message?.includes('uniq_hub_hospital_beds')) {
      return res.status(409).json({ error: 'Já existe um leito com este código nesta clínica.' });
    }
    return res.status(500).json({ error: error.message });
  }
  return res.status(201).json({ bed: data });
};

export const listHubHospitalizations = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
  let q = supabaseAdmin
    .from('hub_hospitalizations')
    .select('*, hub_hospital_beds(code, label), hub_pets(name, species), hub_guardians(full_name)')
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .order('admitted_at', { ascending: false });
  const status = req.query.status ? z.string().safeParse(req.query.status) : null;
  if (status?.success) q = q.eq('status', status.data);
  const hosp_case_id = req.query.hub_case_id ? uuidStr.safeParse(req.query.hub_case_id) : null;
  if (hosp_case_id?.success) q = q.eq('hub_case_id', hosp_case_id.data);
  const hosp_pet_id = req.query.pet_id ? uuidStr.safeParse(req.query.pet_id) : null;
  if (hosp_pet_id?.success) q = q.eq('pet_id', hosp_pet_id.data);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  const hospitalizations = await attachClinicalCaseSummaries((data ?? []) as Record<string, unknown>[]);
  return res.json({ hospitalizations });
};

export const createHubHospitalization = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      unit_id: uuidStr.optional().nullable(),
      pet_id: uuidStr,
      guardian_id: uuidStr.optional().nullable(),
      hub_encounter_id: uuidStr.optional().nullable(),
      hub_case_id: uuidStr.optional().nullable(),
      create_new_case: z.boolean().optional(),
      new_case_title: z.string().trim().max(500).optional().nullable(),
      reopen_reason: z.string().trim().min(8).max(1000).optional().nullable(),
      hub_hospital_bed_id: uuidStr.optional().nullable(),
      hub_staff_member_id: uuidStr.optional().nullable(),
      admission_notes: z.string().trim().max(4000).optional().nullable(),
      reason: z.string().trim().max(1000).optional().nullable(),
      daily_hub_service_type_id: uuidStr.optional().nullable(),
      daily_unit_amount: z.number().min(0).optional().nullable(),
      daily_includes_medication: z.boolean().optional().default(false),
      /** Slot da agenda (ex.: diária agendada) — reusa em vez de espelhar walk-in. */
      hub_appointment_id: uuidStr.optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;

  if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
    return res.status(400).json({ error: 'Pet inválido' });
  }
  if (!(await assertGuardianInClinic(b.clinic_id, b.guardian_id))) {
    return res.status(400).json({ error: 'Tutor inválido' });
  }
  if (b.guardian_id && !(await assertGuardianLinkedToPet(b.pet_id, b.guardian_id))) {
    return res.status(400).json({ error: 'Tutor inválido' });
  }
  if (!(await assertUnitInClinic(b.clinic_id, b.unit_id))) {
    return res.status(400).json({ error: 'Unidade inválida' });
  }
  if (!(await assertHospitalBedInClinic(b.clinic_id, b.hub_hospital_bed_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }
  if (!(await assertStaffInClinic(b.clinic_id, b.hub_staff_member_id))) {
    return res.status(400).json({ error: 'Referência inválida' });
  }

  let reuseAppointmentId: string | null = b.hub_appointment_id ?? null;
  if (reuseAppointmentId) {
    const { data: appt, error: apptErr } = await supabaseAdmin
      .from('hub_appointments')
      .select('id, pet_id, status, deleted_at')
      .eq('id', reuseAppointmentId)
      .eq('clinic_id', b.clinic_id)
      .maybeSingle();
    if (apptErr) return res.status(500).json({ error: apptErr.message });
    if (!appt || (appt as { deleted_at?: string | null }).deleted_at) {
      return res.status(400).json({ error: 'Agendamento não encontrado para vincular à internação' });
    }
    const apptPet = (appt as { pet_id?: string | null }).pet_id ?? null;
    if (apptPet && apptPet !== b.pet_id) {
      return res.status(400).json({ error: 'O agendamento não pertence a este pet' });
    }
    if ((appt as { status?: string | null }).status === 'cancelled') {
      return res.status(400).json({ error: 'Não é possível internar a partir de um agendamento cancelado' });
    }
  }

  // Idempotência / concorrência: no máximo uma internação ativa por pet.
  const { data: activeForPet, error: activePetErr } = await supabaseAdmin
    .from('hub_hospitalizations')
    .select('id')
    .eq('clinic_id', b.clinic_id)
    .eq('pet_id', b.pet_id)
    .eq('status', 'active')
    .is('deleted_at', null)
    .limit(1)
    .maybeSingle();
  if (activePetErr) return res.status(500).json({ error: activePetErr.message });
  if (activeForPet) {
    return res.status(409).json({
      error: 'Este pet já possui uma internação ativa nesta clínica.',
      code: 'HOSPITALIZATION_PET_ACTIVE',
      hospitalization_id: (activeForPet as { id: string }).id,
    });
  }

  if (b.hub_hospital_bed_id) {
    const { data: bed, error: bedErr } = await supabaseAdmin
      .from('hub_hospital_beds')
      .select('id, status')
      .eq('id', b.hub_hospital_bed_id)
      .eq('clinic_id', b.clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (bedErr) return res.status(500).json({ error: bedErr.message });
    if (!bed) return res.status(400).json({ error: 'Leito não encontrado' });
    if (bed.status === 'maintenance') {
      return res.status(409).json({ error: 'Este leito está em manutenção.' });
    }
    if (bed.status === 'occupied') {
      return res.status(409).json({
        error: 'Este leito já está ocupado.',
        code: 'HOSPITALIZATION_BED_OCCUPIED',
      });
    }

    const { data: activeOnBed, error: activeBedErr } = await supabaseAdmin
      .from('hub_hospitalizations')
      .select('id')
      .eq('clinic_id', b.clinic_id)
      .eq('hub_hospital_bed_id', b.hub_hospital_bed_id)
      .eq('status', 'active')
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle();
    if (activeBedErr) return res.status(500).json({ error: activeBedErr.message });
    if (activeOnBed) {
      return res.status(409).json({
        error: 'Este leito já está ocupado.',
        code: 'HOSPITALIZATION_BED_OCCUPIED',
        hospitalization_id: (activeOnBed as { id: string }).id,
      });
    }
  }

  let dailyUnitAmount: number | null = b.daily_unit_amount ?? null;
  if (b.daily_hub_service_type_id) {
    const { data: svc, error: svcErr } = await supabaseAdmin
      .from('hub_service_types')
      .select('id, name, sale_amount, service_group, active, deleted_at')
      .eq('id', b.daily_hub_service_type_id)
      .eq('clinic_id', b.clinic_id)
      .maybeSingle();
    if (svcErr) return res.status(500).json({ error: svcErr.message });
    if (!svc || svc.deleted_at || svc.active === false) {
      return res.status(400).json({ error: 'Serviço de diária não encontrado' });
    }
    if (String(svc.service_group) !== 'internacao') {
      return res.status(400).json({ error: 'Serviço de diária deve pertencer ao grupo Internação' });
    }
    if (dailyUnitAmount == null) {
      dailyUnitAmount = roundMoney2(Number(svc.sale_amount ?? 0));
    }
  }

  let caseId: string;
  let encounterId: string;
  try {
    const resolved = await ensureCaseAndAdmissionEncounter({
      clinic_id: b.clinic_id,
      unit_id: b.unit_id,
      pet_id: b.pet_id,
      guardian_id: b.guardian_id,
      hub_encounter_id: b.hub_encounter_id,
      hub_case_id: b.hub_case_id,
      create_new_case: b.create_new_case,
      new_case_title: b.new_case_title,
      encounter_chief_complaint: b.reason ?? b.admission_notes ?? 'Admissão de internação',
      reopen_reason: b.reopen_reason,
      reopened_by: req.user?.id ?? null,
      hub_staff_member_id: b.hub_staff_member_id,
      hub_service_type_id: b.daily_hub_service_type_id ?? null,
    });
    caseId = resolved.case_id;
    encounterId = resolved.encounter_id;
  } catch (e) {
    if (e instanceof CaseSelectionRequiredError || e instanceof CaseReopenRequiredError) {
      return res.status(409).json({ error: e.message, code: e.code });
    }
    return res.status(400).json({ error: (e as Error)?.message });
  }

  const { data, error } = await supabaseAdmin
    .from('hub_hospitalizations')
    .insert({
      clinic_id: b.clinic_id,
      unit_id: b.unit_id ?? null,
      pet_id: b.pet_id,
      guardian_id: b.guardian_id ?? null,
      hub_case_id: caseId,
      hub_encounter_id: encounterId,
      hub_hospital_bed_id: b.hub_hospital_bed_id ?? null,
      hub_staff_member_id: b.hub_staff_member_id ?? null,
      admission_notes: b.admission_notes ?? null,
      reason: b.reason ?? null,
      daily_hub_service_type_id: b.daily_hub_service_type_id ?? null,
      daily_unit_amount: dailyUnitAmount,
      daily_includes_medication: b.daily_includes_medication ?? false,
      status: 'active',
    })
    .select('*')
    .single();
  if (error) {
    const code = (error as { code?: string }).code;
    if (code === '23505') {
      return res.status(409).json({
        error: 'Já existe internação ativa para este pet ou leito.',
        code: 'HOSPITALIZATION_ACTIVE_CONFLICT',
      });
    }
    return res.status(500).json({ error: error.message });
  }
  if (b.hub_hospital_bed_id) {
    // Ocupa só se ainda disponível — protege corrida entre dois POSTs.
    const { data: occupied, error: occErr } = await supabaseAdmin
      .from('hub_hospital_beds')
      .update({ status: 'occupied' })
      .eq('id', b.hub_hospital_bed_id)
      .eq('clinic_id', b.clinic_id)
      .eq('status', 'available')
      .select('id')
      .maybeSingle();
    if (occErr) return res.status(500).json({ error: occErr.message });
    if (!occupied) {
      const rolledBackId = (data as { id: string }).id;
      await supabaseAdmin
        .from('hub_hospitalizations')
        .update({ status: 'cancelled', hub_hospital_bed_id: null })
        .eq('id', rolledBackId)
        .eq('clinic_id', b.clinic_id);
      await supabaseAdmin
        .from('hub_encounters')
        .update({ status: 'cancelled', completed_at: new Date().toISOString() })
        .eq('id', encounterId)
        .eq('clinic_id', b.clinic_id)
        .in('status', ['in_progress', 'waiting']);
      return res.status(409).json({
        error: 'Este leito já está ocupado.',
        code: 'HOSPITALIZATION_BED_OCCUPIED',
      });
    }
  }

  const hospitalizationId = (data as { id: string; admitted_at?: string | null }).id;
  const admittedAt =
    (data as { admitted_at?: string | null }).admitted_at ?? new Date().toISOString();

  // Agenda: reusa slot agendado (diária) ou espelha marco walk-in de admissão.
  let appointmentId: string | null = reuseAppointmentId;
  if (reuseAppointmentId) {
    const { error: reuseErr } = await supabaseAdmin
      .from('hub_appointments')
      .update({ status: 'in_progress' })
      .eq('id', reuseAppointmentId)
      .eq('clinic_id', b.clinic_id)
      .is('deleted_at', null);
    if (reuseErr) {
      await supabaseAdmin
        .from('hub_hospitalizations')
        .update({ status: 'cancelled', hub_hospital_bed_id: null })
        .eq('id', hospitalizationId)
        .eq('clinic_id', b.clinic_id);
      await supabaseAdmin
        .from('hub_encounters')
        .update({ status: 'cancelled', completed_at: new Date().toISOString() })
        .eq('id', encounterId)
        .eq('clinic_id', b.clinic_id)
        .in('status', ['in_progress', 'waiting']);
      return res.status(400).json({
        error: reuseErr.message || 'Não foi possível vincular o agendamento à internação.',
      });
    }
  } else {
    try {
      appointmentId = await insertLinkedClinicalAppointment({
        clinicId: b.clinic_id,
        unitId: b.unit_id,
        petId: b.pet_id,
        guardianId: b.guardian_id,
        staffMemberId: b.hub_staff_member_id,
        serviceTypeId: b.daily_hub_service_type_id,
        serviceGroup: 'internacao',
        startsAt: admittedAt,
        title: b.reason?.trim() || 'Internação',
        status: 'in_progress',
        appointmentKind: 'clinical_walk_in',
        notes: b.admission_notes ?? null,
        intakeHubCaseId: caseId,
        required: true,
      });
    } catch (mirrorErr: unknown) {
      await supabaseAdmin
        .from('hub_hospitalizations')
        .update({ status: 'cancelled', hub_hospital_bed_id: null })
        .eq('id', hospitalizationId)
        .eq('clinic_id', b.clinic_id);
      await supabaseAdmin
        .from('hub_encounters')
        .update({ status: 'cancelled', completed_at: new Date().toISOString() })
        .eq('id', encounterId)
        .eq('clinic_id', b.clinic_id)
        .in('status', ['in_progress', 'waiting']);
      return res.status(400).json({
        error: (mirrorErr as Error)?.message || 'Não foi possível espelhar a internação na agenda.',
      });
    }
  }

  let hospitalization = data as Record<string, unknown>;
  if (appointmentId) {
    await supabaseAdmin
      .from('hub_encounters')
      .update({ hub_appointment_id: appointmentId })
      .eq('id', encounterId)
      .eq('clinic_id', b.clinic_id)
      .is('hub_appointment_id', null);

    const { data: linked } = await supabaseAdmin
      .from('hub_hospitalizations')
      .update({ hub_appointment_id: appointmentId })
      .eq('id', hospitalizationId)
      .eq('clinic_id', b.clinic_id)
      .select('*')
      .maybeSingle();
    if (linked) hospitalization = linked as Record<string, unknown>;
  }

  void recordTimelineEvent({
    clinic_id: b.clinic_id,
    pet_id: b.pet_id,
    hub_case_id: caseId,
    hub_encounter_id: encounterId,
    event_type: 'hospitalization_started',
    ref_type: 'hospitalization',
    ref_id: hospitalizationId,
    title: 'Internação iniciada',
    body: b.reason ?? b.admission_notes ?? null,
    created_by: b.hub_staff_member_id ?? null,
  });

  if (encounterId) {
    void syncOpenComandasAfterEncounterChargeableChange(b.clinic_id, encounterId);
  }

  return res.status(201).json({ hospitalization });
};

export const getHubHospitalization = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!id.success || !clinic_id.success) return res.status(400).json({ error: 'id e clinic_id obrigatórios' });
  const { data, error } = await supabaseAdmin
    .from('hub_hospitalizations')
    .select('*, hub_hospital_beds(code, label), hub_pets(name, species), hub_guardians(full_name)')
    .eq('id', id.data)
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Internação não encontrada' });
  return res.json({ hospitalization: data });
};

export const patchHubHospitalization = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const parsed = z
    .object({
      clinic_id: uuidStr,
      status: z.enum(['active', 'discharged', 'death', 'transferred', 'cancelled']).optional(),
      discharge_notes: z.string().trim().max(4000).optional().nullable(),
      reason: z.string().trim().max(1000).optional().nullable(),
      hub_case_id: uuidStr.optional().nullable(),
      create_new_case: z.boolean().optional(),
      new_case_title: z.string().trim().max(500).optional().nullable(),
      hub_hospital_bed_id: uuidStr.optional().nullable(),
      daily_hub_service_type_id: uuidStr.optional().nullable(),
      daily_unit_amount: z.number().min(0).optional().nullable(),
      daily_includes_medication: z.boolean().optional(),
      /** Payload de óbito do pet — obrigatório quando status=death. */
      pet_death: clinicalDeathPayloadSchema,
    })
    .safeParse(req.body);
  if (!id.success || !parsed.success) return res.status(400).json({ error: 'Dados inválidos' });
  const {
    clinic_id,
    create_new_case,
    new_case_title,
    hub_case_id,
    hub_hospital_bed_id,
    pet_death,
    ...patch
  } = parsed.data;
  const { data: existing, error: getErr } = await supabaseAdmin
    .from('hub_hospitalizations')
    .select(
      'id, hub_hospital_bed_id, status, pet_id, guardian_id, hub_encounter_id, hub_case_id, unit_id, admission_notes, reason, hub_appointment_id, discharged_at',
    )
    .eq('id', id.data)
    .eq('clinic_id', clinic_id)
    .maybeSingle();
  if (getErr) return res.status(500).json({ error: getErr.message });
  if (!existing) return res.status(404).json({ error: 'Internação não encontrada' });

  const update: Record<string, unknown> = { ...patch };
  if (hub_hospital_bed_id !== undefined) {
    if (hub_hospital_bed_id) {
      const { data: bed, error: bedErr } = await supabaseAdmin
        .from('hub_hospital_beds')
        .select('id, status')
        .eq('id', hub_hospital_bed_id)
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      if (bedErr) return res.status(500).json({ error: bedErr.message });
      if (!bed) return res.status(400).json({ error: 'Leito não encontrado' });
      const currentBedId = (existing as { hub_hospital_bed_id?: string | null }).hub_hospital_bed_id ?? null;
      if (bed.status === 'occupied' && bed.id !== currentBedId) {
        return res.status(409).json({ error: 'Este leito já está ocupado.' });
      }
      if (bed.status === 'maintenance') {
        return res.status(409).json({ error: 'Este leito está em manutenção.' });
      }
    }
    update.hub_hospital_bed_id = hub_hospital_bed_id;
  }
  if (create_new_case || hub_case_id) {
    try {
      const resolved = await ensureCaseAndAdmissionEncounter({
        clinic_id,
        unit_id: (existing as { unit_id?: string | null }).unit_id,
        pet_id: (existing as { pet_id: string }).pet_id,
        guardian_id: (existing as { guardian_id?: string | null }).guardian_id,
        hub_encounter_id: (existing as { hub_encounter_id?: string | null }).hub_encounter_id,
        hub_case_id,
        create_new_case,
        new_case_title,
        encounter_chief_complaint:
          (existing as { reason?: string | null }).reason ??
          (existing as { admission_notes?: string | null }).admission_notes ??
          'Vínculo de internação',
        reopened_by: req.user?.id ?? null,
      });
      update.hub_case_id = resolved.case_id;
      if (!(existing as { hub_encounter_id?: string | null }).hub_encounter_id) {
        update.hub_encounter_id = resolved.encounter_id;
      }
    } catch (e) {
      if (e instanceof CaseSelectionRequiredError || e instanceof CaseReopenRequiredError) {
        return res.status(409).json({ error: e.message, code: e.code });
      }
      return res.status(400).json({ error: (e as Error)?.message });
    }
  }
  const closingHospitalization =
    patch.status === 'discharged' || patch.status === 'death' || patch.status === 'transferred';
  const cancellingHospitalization = patch.status === 'cancelled';

  // Óbito: registro centralizado do pet + status da internação na mesma RPC (atômico).
  let petDeathPending: PetDeathPendingCounts | undefined;
  if (patch.status === 'death') {
    if (!pet_death?.death_type) {
      return res.status(400).json({
        error: 'Informe pet_death.death_type para registrar óbito na internação',
        code: 'pet_death_required',
      });
    }
    const deathResult = await registerPetDeath({
      clinic_id,
      pet_id: (existing as { pet_id: string }).pet_id,
      deceased_at: pet_death.deceased_at ?? new Date().toISOString(),
      death_type: pet_death.death_type,
      death_cause: pet_death.death_cause ?? null,
      death_notes: pet_death.death_notes ?? patch.discharge_notes ?? null,
      death_source: 'hospitalization',
      death_ref_id: id.data,
      archive: pet_death.archive ?? false,
      hub_case_id: (existing as { hub_case_id?: string | null }).hub_case_id ?? hub_case_id ?? null,
      hub_encounter_id: (existing as { hub_encounter_id?: string | null }).hub_encounter_id ?? null,
      actor_user_id: req.user?.id ?? null,
    });
    if (!deathResult.ok) {
      return res.status(deathResult.status).json({ error: deathResult.error, code: deathResult.code });
    }
    petDeathPending = deathResult.pending;
    // Status/discharge já aplicados pela RPC — não reaplicar no update local.
    delete update.status;
    delete update.discharge_notes;
  } else if (closingHospitalization) {
    // death/transferred também precisam de discharged_at para diárias e fila do Caixa.
    update.discharged_at =
      (existing as { discharged_at?: string | null }).discharged_at ?? new Date().toISOString();
  }

  const { data, error } = await supabaseAdmin
    .from('hub_hospitalizations')
    .update(Object.keys(update).length ? update : { updated_at: new Date().toISOString() })
    .eq('id', id.data)
    .eq('clinic_id', clinic_id)
    .select('*, hub_hospital_beds(code, label), hub_pets(name, species), hub_guardians(full_name)')
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });

  if (closingHospitalization || cancellingHospitalization) {
    try {
      const { closeHospitalizationMedPlan } = await import('./hospitalizationMedPlanService');
      await closeHospitalizationMedPlan({
        clinicId: clinic_id,
        hospitalizationId: id.data,
        hospitalizationStatus: (patch.status ?? 'discharged') as
          | 'discharged'
          | 'death'
          | 'transferred'
          | 'cancelled',
      });
    } catch (e) {
      console.error('closeHospitalizationMedPlan', e);
    }
  }

  const discharged = closingHospitalization;
  const linkedAppointmentId = (existing as { hub_appointment_id?: string | null }).hub_appointment_id ?? null;
  const linkedEncounterId = (existing as { hub_encounter_id?: string | null }).hub_encounter_id ?? null;
  if (discharged) {
    await setLinkedAppointmentStatus({
      clinicId: clinic_id,
      appointmentId: linkedAppointmentId,
      status: 'done',
    });
    // Libera o atendimento clínico para a fila do Caixa (comanda do encounter).
    if (linkedEncounterId) {
      const { data: enc } = await supabaseAdmin
        .from('hub_encounters')
        .select('id, status')
        .eq('id', linkedEncounterId)
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      if (enc && !['completed', 'cancelled'].includes(String(enc.status ?? ''))) {
        await supabaseAdmin
          .from('hub_encounters')
          .update({ status: 'completed', completed_at: new Date().toISOString() })
          .eq('id', linkedEncounterId)
          .eq('clinic_id', clinic_id);
        // Alta: sincroniza comanda do encounter para refletir diárias/cargos adicionados
        // após o atendimento ter sido "paused" sem comanda aberta.
        try {
          const { syncOpenComandasAfterEncounterCompleted } = await import('./hubComandasController.js');
          await syncOpenComandasAfterEncounterCompleted(clinic_id, linkedEncounterId);
        } catch (err) {
          console.warn('syncOpenComandasAfterEncounterCompleted (hospitalization)', (err as Error)?.message);
        }
      }
    }
  } else if (patch.status === 'cancelled') {
    await setLinkedAppointmentStatus({
      clinicId: clinic_id,
      appointmentId: linkedAppointmentId,
      status: 'cancelled',
    });
  }

  const prevBedId = (existing as { hub_hospital_bed_id?: string | null }).hub_hospital_bed_id ?? null;
  const nextBedId = hub_hospital_bed_id !== undefined ? hub_hospital_bed_id ?? null : prevBedId;
  if (discharged || cancellingHospitalization) {
    const toFree = nextBedId ?? prevBedId;
    if (toFree) {
      await supabaseAdmin
        .from('hub_hospital_beds')
        .update({ status: 'available' })
        .eq('id', toFree)
        .eq('clinic_id', clinic_id);
    }
    if (prevBedId && prevBedId !== toFree) {
      await supabaseAdmin
        .from('hub_hospital_beds')
        .update({ status: 'available' })
        .eq('id', prevBedId)
        .eq('clinic_id', clinic_id);
    }
  } else if (hub_hospital_bed_id !== undefined && prevBedId !== nextBedId) {
    if (prevBedId) {
      await supabaseAdmin
        .from('hub_hospital_beds')
        .update({ status: 'available' })
        .eq('id', prevBedId)
        .eq('clinic_id', clinic_id);
    }
    if (nextBedId) {
      const { data: occupiedBed, error: occupyErr } = await supabaseAdmin
        .from('hub_hospital_beds')
        .update({ status: 'occupied' })
        .eq('id', nextBedId)
        .eq('clinic_id', clinic_id)
        .eq('status', 'available')
        .select('id')
        .maybeSingle();
      if (occupyErr) return res.status(500).json({ error: occupyErr.message });
      if (!occupiedBed) {
        // Reverte a troca de leito se o destino já foi ocupado.
        await supabaseAdmin
          .from('hub_hospitalizations')
          .update({ hub_hospital_bed_id: prevBedId })
          .eq('id', id.data)
          .eq('clinic_id', clinic_id);
        if (prevBedId) {
          await supabaseAdmin
            .from('hub_hospital_beds')
            .update({ status: 'occupied' })
            .eq('id', prevBedId)
            .eq('clinic_id', clinic_id);
        }
        return res.status(409).json({
          error: 'Este leito já está ocupado.',
          code: 'HOSPITALIZATION_BED_OCCUPIED',
        });
      }
    }
  }

  // Cancelamento: encerra encounter/appointment espelhados para não bloquear handoff de saída.
  if (cancellingHospitalization && linkedEncounterId) {
    await supabaseAdmin
      .from('hub_encounters')
      .update({ status: 'cancelled', completed_at: new Date().toISOString() })
      .eq('id', linkedEncounterId)
      .eq('clinic_id', clinic_id)
      .in('status', ['in_progress', 'waiting']);
  }

  const hospData = data as Record<string, unknown> | null;
  if (hospData) {
    const closeStatus = patch.status;
    // Óbito: timeline já gravada na RPC (pet_death_recorded + hospitalization_death).
    if (closeStatus === 'discharged' || closeStatus === 'transferred') {
      const timelineTitle =
        closeStatus === 'discharged' ? 'Alta da internação' : 'Transferência — internação encerrada';
      void recordTimelineEvent({
        clinic_id,
        pet_id: hospData.pet_id as string,
        hub_case_id: hospData.hub_case_id as string | null,
        hub_encounter_id: hospData.hub_encounter_id as string | null,
        event_type: closeStatus === 'discharged' ? 'hospitalization_discharged' : 'hospitalization_transferred',
        ref_type: 'hospitalization',
        ref_id: id.data,
        title: timelineTitle,
        body: patch.discharge_notes ?? null,
      });
    }
    if (hospData.pet_id) {
      const { scheduleReceptionSync } = await import('./receptionSync');
      scheduleReceptionSync(clinic_id, hospData.pet_id as string);
    }
  }

  return res.json({
    hospitalization: data,
    ...(petDeathPending ? { pet_death_pending: petDeathPending } : {}),
  });
};

export const addHubHospitalizationDailyNote = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const parsed = z
    .object({
      note_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      evolution_notes: z.string().trim().min(1).max(8000),
      hub_staff_member_id: uuidStr.optional().nullable(),
    })
    .safeParse(req.body);
  if (!id.success || !parsed.success) return res.status(400).json({ error: 'Dados inválidos' });
  const { data, error } = await supabaseAdmin
    .from('hub_hospitalization_daily_notes')
    .upsert({ hospitalization_id: id.data, ...parsed.data }, { onConflict: 'hospitalization_id,note_date' })
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ note: data });
};

// ── Hospitalization events ────────────────────────────────────────────────────

const hospitalizationEventKindSchema = z.enum(['vital', 'medication', 'feeding', 'fluid', 'nursing', 'note']);

export const listHubHospitalizationEvents = async (req: Request, res: Response) => {
  // Preferência: ID na rota (`/hospitalizations/:id/events`). Query `hospitalization_id` permanece por compatibilidade.
  const hospitalizationId = resolveHospitalizationEventsId(
    req.params.id,
    req.query.hospitalization_id,
  );
  if (!hospitalizationId) {
    return res.status(400).json({ error: 'id da internação obrigatório (rota ou hospitalization_id)' });
  }

  let q = supabaseAdmin
    .from('hub_hospitalization_events')
    .select('id, hospitalization_id, kind, recorded_at, payload, hub_staff_member_id, created_at')
    .eq('hospitalization_id', hospitalizationId)
    .order('recorded_at', { ascending: false })
    .limit(500);

  if (req.query.kind) {
    const k = hospitalizationEventKindSchema.safeParse(req.query.kind);
    if (k.success) q = q.eq('kind', k.data);
  }

  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ events: data ?? [] });
};

export const createHubHospitalizationEvent = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const parsed = z
    .object({
      clinic_id: uuidStr.optional(),
      kind: hospitalizationEventKindSchema,
      recorded_at: z.string().datetime({ offset: true }).optional(),
      payload: z.record(z.string(), z.unknown()).optional().default({}),
      hub_staff_member_id: uuidStr.optional().nullable(),
    })
    .safeParse(req.body);
  if (!id.success || !parsed.success) return res.status(400).json({ error: 'Dados inválidos' });
  const b = parsed.data;
  const { data, error } = await supabaseAdmin
    .from('hub_hospitalization_events')
    .insert({
      hospitalization_id: id.data,
      kind: b.kind,
      recorded_at: b.recorded_at ?? new Date().toISOString(),
      payload: b.payload,
      hub_staff_member_id: b.hub_staff_member_id ?? null,
    })
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: error.message });
  return res.status(201).json({ event: data });
};

// ── Clinical case summaries (hospitalizations & surgeries) ───────────────────

async function attachClinicalCaseSummaries(
  rows: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const caseIds = [
    ...new Set(
      rows
        .map((r) => r.hub_case_id as string | null | undefined)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (caseIds.length === 0) {
    return rows.map((r) => ({ ...r, hub_clinical_cases: r.hub_clinical_cases ?? null }));
  }
  const { data: cases } = await supabaseAdmin
    .from('hub_clinical_cases')
    .select('id, title, status')
    .in('id', caseIds)
    .is('deleted_at', null);
  const byId = new Map(
    ((cases ?? []) as Array<{ id: string; title: string; status: string | null }>).map((c) => [c.id, c]),
  );
  return rows.map((r) => {
    const caseId = r.hub_case_id as string | null | undefined;
    return {
      ...r,
      hub_clinical_cases: caseId ? byId.get(caseId) ?? null : null,
    };
  });
}

// ── Surgeries ─────────────────────────────────────────────────────────────────

export const listHubSurgeries = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
  let q = supabaseAdmin
    .from('hub_surgeries')
    .select('*, hub_pets(name), hub_guardians(full_name)')
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .order('scheduled_at', { ascending: true });
  const status = req.query.status ? z.string().safeParse(req.query.status) : null;
  if (status?.success) q = q.eq('status', status.data);
  const surg_case_id = req.query.hub_case_id ? uuidStr.safeParse(req.query.hub_case_id) : null;
  if (surg_case_id?.success) q = q.eq('hub_case_id', surg_case_id.data);
  const surg_pet_id = req.query.pet_id ? uuidStr.safeParse(req.query.pet_id) : null;
  if (surg_pet_id?.success) q = q.eq('pet_id', surg_pet_id.data);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  const surgeries = await attachClinicalCaseSummaries((data ?? []) as Record<string, unknown>[]);
  return res.json({ surgeries });
};

export const getHubSurgery = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!id.success || !clinic_id.success) return res.status(400).json({ error: 'id e clinic_id obrigatórios' });
  const { data, error } = await supabaseAdmin
    .from('hub_surgeries')
    .select('*, hub_pets(name, species), hub_guardians(full_name)')
    .eq('id', id.data)
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Cirurgia não encontrada' });
  const [surgery] = await attachClinicalCaseSummaries([data as Record<string, unknown>]);
  const { payables } = await listPayablesForSurgery(clinic_id.data, id.data);
  return res.json({ surgery, payables });
};

const jsonbField = z.record(z.string(), z.unknown()).optional().nullable();

export const createHubSurgery = async (req: Request, res: Response) => {
  const parsed = z
    .object({
      clinic_id: uuidStr,
      unit_id: uuidStr.optional().nullable(),
      pet_id: uuidStr,
      guardian_id: uuidStr.optional().nullable(),
      hub_encounter_id: uuidStr.optional().nullable(),
      hub_case_id: uuidStr.optional().nullable(),
      create_new_case: z.boolean().optional(),
      new_case_title: z.string().trim().max(500).optional().nullable(),
      reopen_reason: z.string().trim().min(8).max(1000).optional().nullable(),
      hub_staff_member_id: uuidStr.optional().nullable(),
      hub_appointment_id: uuidStr.optional().nullable(),
      title: z.string().trim().min(1).max(200),
      scheduled_at: z.string().datetime({ offset: true }).optional().nullable(),
      anesthetic_risk: z.enum(['I', 'II', 'III', 'IV', 'V', 'VI', 'E']).optional().nullable(),
      pre_op: jsonbField,
      procedure: jsonbField,
      team: z.array(z.record(z.string(), z.unknown())).optional().nullable(),
      materials: z.array(z.record(z.string(), z.unknown())).optional().nullable(),
      post_op: jsonbField,
      services: z.array(surgeryServiceInputSchema).optional().default([]),
      // Legacy fields (backward compat)
      anesthesia_notes: z.string().optional().nullable(),
      team_notes: z.string().optional().nullable(),
      materials_notes: z.string().optional().nullable(),
      post_op_notes: z.string().optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;

  const primaryServiceTypeId = b.services[0]?.hub_service_type_id ?? null;

  let caseId: string;
  let encounterId: string;
  try {
    const resolved = await ensureCaseAndAdmissionEncounter({
      clinic_id: b.clinic_id,
      unit_id: b.unit_id,
      pet_id: b.pet_id,
      guardian_id: b.guardian_id,
      hub_encounter_id: b.hub_encounter_id,
      hub_case_id: b.hub_case_id,
      create_new_case: b.create_new_case,
      new_case_title: b.new_case_title,
      encounter_chief_complaint: `Cirurgia: ${b.title}`,
      reopen_reason: b.reopen_reason,
      reopened_by: req.user?.id ?? null,
      hub_staff_member_id: b.hub_staff_member_id,
      hub_service_type_id: primaryServiceTypeId,
    });
    caseId = resolved.case_id;
    encounterId = resolved.encounter_id;
  } catch (e) {
    if (e instanceof CaseSelectionRequiredError || e instanceof CaseReopenRequiredError) {
      return res.status(409).json({ error: e.message, code: e.code });
    }
    return res.status(400).json({ error: (e as Error)?.message });
  }

  // Consultório → Agenda: cria o slot sem sync (evita ficha duplicada).
  // Sem scheduled_at: espelha "agora" para a recepção ver na grade.
  let appointmentId = b.hub_appointment_id ?? null;
  const scheduledAt = b.scheduled_at ?? new Date().toISOString();
  const mirroredFromNow = !b.scheduled_at && !b.hub_appointment_id;
  if (!appointmentId) {
    appointmentId = await insertLinkedClinicalAppointment({
      clinicId: b.clinic_id,
      unitId: b.unit_id,
      petId: b.pet_id,
      guardianId: b.guardian_id,
      staffMemberId: b.hub_staff_member_id,
      serviceTypeId: primaryServiceTypeId,
      serviceGroup: 'cirurgia',
      startsAt: scheduledAt,
      title: b.title,
      status: mirroredFromNow ? 'in_progress' : 'confirmed',
      appointmentKind: mirroredFromNow ? 'clinical_walk_in' : 'standard',
      intakeHubCaseId: caseId,
    });
  }

  if (appointmentId) {
    await supabaseAdmin
      .from('hub_encounters')
      .update({ hub_appointment_id: appointmentId })
      .eq('id', encounterId)
      .eq('clinic_id', b.clinic_id)
      .is('hub_appointment_id', null);
  }

  const { data, error } = await supabaseAdmin
    .from('hub_surgeries')
    .insert({
      clinic_id: b.clinic_id,
      unit_id: b.unit_id ?? null,
      pet_id: b.pet_id,
      guardian_id: b.guardian_id ?? null,
      hub_encounter_id: encounterId,
      hub_case_id: caseId,
      hub_appointment_id: appointmentId,
      hub_staff_member_id: b.hub_staff_member_id ?? null,
      title: b.title,
      scheduled_at: scheduledAt,
      anesthetic_risk: b.anesthetic_risk ?? null,
      pre_op: b.pre_op ?? {},
      procedure: b.procedure ?? {},
      team: stripTeamFinancialFields(b.team ?? []),
      materials: b.materials ?? [],
      post_op: b.post_op ?? {},
      anesthesia_notes: b.anesthesia_notes ?? null,
      team_notes: b.team_notes ?? null,
      materials_notes: b.materials_notes ?? null,
      post_op_notes: b.post_op_notes ?? null,
      status: 'scheduled',
    })
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: error.message });

  const surgeryId = (data as { id: string }).id;
  let payables: Awaited<ReturnType<typeof syncSurgeryTeamPayables>>['payables'] = [];
  const unitForPayable = (b.unit_id as string | null | undefined) ?? null;
  if (unitForPayable && Array.isArray(b.team) && b.team.length) {
    const synced = await syncSurgeryTeamPayables({
      clinicId: b.clinic_id,
      unitId: unitForPayable,
      surgeryId,
      surgeryTitle: b.title,
      team: b.team,
      createdByUserId: req.user?.id ?? null,
    });
    if (synced.error && String(synced.error).includes('hub_payables')) {
      // migração ainda não aplicada — não bloqueia criação da ficha
      payables = [];
    } else if (synced.error) {
      return res.status(400).json({ error: synced.error, surgery: data });
    } else {
      payables = synced.payables;
    }
  }
  if (b.services.length > 0) {
    try {
      await insertSurgeryServicesBatch({
        clinicId: b.clinic_id,
        surgeryId,
        appointmentId,
        userId: req.user?.id,
        services: b.services,
      });
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message, surgery: data });
    }
  }

  // Agendamento: usar `note` (surgery_performed é reservado para conclusão)
  void recordTimelineEvent({
    clinic_id: b.clinic_id,
    pet_id: b.pet_id,
    hub_case_id: caseId,
    hub_encounter_id: encounterId,
    event_type: 'note',
    ref_type: 'surgery',
    ref_id: surgeryId,
    title: `Cirurgia agendada: ${b.title}`,
    created_by: b.hub_staff_member_id ?? null,
  });

  if (encounterId) {
    void syncOpenComandasAfterEncounterChargeableChange(b.clinic_id, encounterId);
  }

  const { data: services } = await supabaseAdmin
    .from('hub_surgery_services')
    .select('*')
    .eq('surgery_id', surgeryId)
    .is('deleted_at', null)
    .order('sort_order', { ascending: true });

  return res.status(201).json({ surgery: data, services: services ?? [], payables });
};

export const patchHubSurgery = async (req: Request, res: Response) => {
  const id = uuidStr.safeParse(req.params.id);
  const parsed = z
    .object({
      clinic_id: uuidStr,
      status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled']).optional(),
      scheduled_at: z.string().datetime({ offset: true }).optional().nullable(),
      started_at: z.string().datetime({ offset: true }).optional().nullable(),
      completed_at: z.string().datetime({ offset: true }).optional().nullable(),
      discharge_at: z.string().datetime({ offset: true }).optional().nullable(),
      anesthetic_risk: z.enum(['I', 'II', 'III', 'IV', 'V', 'VI', 'E']).optional().nullable(),
      hub_staff_member_id: uuidStr.optional().nullable(),
      pre_op: jsonbField,
      procedure: jsonbField,
      team: z.array(z.record(z.string(), z.unknown())).optional().nullable(),
      materials: z.array(z.record(z.string(), z.unknown())).optional().nullable(),
      post_op: jsonbField,
      anesthesia_notes: z.string().optional().nullable(),
      team_notes: z.string().optional().nullable(),
      materials_notes: z.string().optional().nullable(),
      post_op_notes: z.string().optional().nullable(),
      hub_case_id: uuidStr.optional().nullable(),
      create_new_case: z.boolean().optional(),
      new_case_title: z.string().trim().max(500).optional().nullable(),
      reopen_reason: z.string().trim().min(8).max(1000).optional().nullable(),
      clinical_outcome: z.enum(['death']).optional().nullable(),
      pet_death: clinicalDeathPayloadSchema,
    })
    .safeParse(req.body);
  if (!id.success || !parsed.success) return res.status(400).json({ error: 'Dados inválidos' });
  const {
    clinic_id,
    create_new_case,
    new_case_title,
    hub_case_id,
    reopen_reason,
    pet_death,
    clinical_outcome,
    ...patch
  } = parsed.data;

  const { data: existing } = await supabaseAdmin
    .from('hub_surgeries')
    .select(
      'pet_id, guardian_id, unit_id, hub_case_id, hub_encounter_id, hub_staff_member_id, hub_appointment_id, title, status, team, discharge_at, completed_at, deleted_at',
    )
    .eq('id', id.data)
    .eq('clinic_id', clinic_id)
    .is('deleted_at', null)
    .maybeSingle();
  if (!existing) {
    console.warn('patchHubSurgery: cirurgia não encontrada', { id: id.data, clinic_id });
    return res.status(404).json({ error: 'Cirurgia não encontrada' });
  }

  const rawTeamForSync = Array.isArray(patch.team) ? patch.team : null;
  const update: Record<string, unknown> = { ...patch };
  if (Array.isArray(patch.team)) {
    update.team = stripTeamFinancialFields(patch.team);
  }
  const existingStatus = (existing as { status?: string }).status;
  const linkedAppointmentId = (existing as { hub_appointment_id?: string | null }).hub_appointment_id;
  const existingDischargeAt = (existing as { discharge_at?: string | null }).discharge_at ?? null;

  let petDeathPending: PetDeathPendingCounts | undefined;
  if (clinical_outcome === 'death') {
    if (!pet_death?.death_type) {
      return res.status(400).json({
        error: 'Informe pet_death.death_type para registrar óbito na cirurgia',
        code: 'pet_death_required',
      });
    }
    const deathResult = await registerPetDeath({
      clinic_id,
      pet_id: (existing as { pet_id: string }).pet_id,
      deceased_at: pet_death.deceased_at ?? new Date().toISOString(),
      death_type: pet_death.death_type,
      death_cause: pet_death.death_cause ?? null,
      death_notes: pet_death.death_notes ?? null,
      death_source: 'surgery',
      death_ref_id: id.data,
      archive: pet_death.archive ?? false,
      hub_case_id: (existing as { hub_case_id?: string | null }).hub_case_id ?? hub_case_id ?? null,
      hub_encounter_id: (existing as { hub_encounter_id?: string | null }).hub_encounter_id ?? null,
      actor_user_id: req.user?.id ?? null,
    });
    if (!deathResult.ok) {
      return res.status(deathResult.status).json({ error: deathResult.error, code: deathResult.code });
    }
    petDeathPending = deathResult.pending;
    // clinical_outcome já setado pela RPC
  }

  // Alta ambulatorial só após o procedimento concluído — não confunde com "completed".
  if (patch.discharge_at) {
    const statusAfter = patch.status ?? existingStatus;
    if (statusAfter !== 'completed') {
      return res.status(400).json({
        error: 'Registre a alta clínica só depois de concluir o procedimento cirúrgico.',
      });
    }
  }
  if (patch.status === 'completed' && update.completed_at === undefined) {
    update.completed_at =
      (existing as { completed_at?: string | null }).completed_at ?? new Date().toISOString();
  }

  // Reagenda o slot enquanto a ficha ainda está scheduled.
  if (
    patch.scheduled_at &&
    existingStatus === 'scheduled' &&
    patch.status !== 'in_progress' &&
    patch.status !== 'completed' &&
    patch.status !== 'cancelled'
  ) {
    await rescheduleLinkedAppointment({
      clinicId: clinic_id,
      appointmentId: linkedAppointmentId,
      startsAt: patch.scheduled_at,
    });
  }

  const becomingOrAlreadyActive =
    patch.status === 'in_progress' ||
    (existingStatus === 'in_progress' && patch.status === undefined);
  if (becomingOrAlreadyActive) {
    const staffId =
      (patch.hub_staff_member_id as string | null | undefined) ??
      (existing as { hub_staff_member_id?: string | null }).hub_staff_member_id ??
      null;
    try {
      const moved = await advanceLinkedAppointmentOnSurgeryStart({
        clinicId: clinic_id,
        appointmentId: linkedAppointmentId,
        staffMemberId: staffId,
      });
      if (moved?.moved && update.scheduled_at === undefined) {
        update.scheduled_at = moved.starts_at;
      }
    } catch (e) {
      return res.status(400).json({ error: (e as Error)?.message || 'Erro ao atualizar o agendamento da cirurgia' });
    }
  }

  const needsCaseOnComplete =
    patch.status === 'completed' &&
    !hub_case_id &&
    !create_new_case &&
    !(existing as { hub_case_id?: string | null }).hub_case_id;

  if (create_new_case || hub_case_id || needsCaseOnComplete) {
    try {
      const ex = existing as {
        pet_id: string;
        guardian_id?: string | null;
        unit_id?: string | null;
        hub_case_id?: string | null;
        hub_encounter_id?: string | null;
        hub_staff_member_id?: string | null;
        hub_appointment_id?: string | null;
        title: string;
      };
      const resolved = await ensureCaseAndAdmissionEncounter({
        clinic_id,
        unit_id: ex.unit_id,
        pet_id: ex.pet_id,
        guardian_id: ex.guardian_id,
        hub_encounter_id: ex.hub_encounter_id,
        hub_case_id,
        create_new_case: create_new_case || needsCaseOnComplete,
        new_case_title: new_case_title?.trim() || ex.title,
        encounter_chief_complaint: `Cirurgia: ${ex.title}`,
        reopen_reason,
        reopened_by: req.user?.id ?? null,
        hub_staff_member_id: ex.hub_staff_member_id,
      });
      update.hub_case_id = resolved.case_id;
      if (!ex.hub_encounter_id) {
        update.hub_encounter_id = resolved.encounter_id;
      }
      if (ex.hub_appointment_id && !ex.hub_encounter_id) {
        await supabaseAdmin
          .from('hub_encounters')
          .update({ hub_appointment_id: ex.hub_appointment_id })
          .eq('id', resolved.encounter_id)
          .eq('clinic_id', clinic_id)
          .is('hub_appointment_id', null);
      }
    } catch (e) {
      if (e instanceof CaseSelectionRequiredError || e instanceof CaseReopenRequiredError) {
        return res.status(409).json({ error: e.message, code: e.code });
      }
      return res.status(400).json({ error: (e as Error)?.message });
    }
  }

  const { data, error } = await supabaseAdmin
    .from('hub_surgeries')
    .update(update)
    .eq('id', id.data)
    .eq('clinic_id', clinic_id)
    .select('*')
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) {
    console.warn('patchHubSurgery: update sem linha', { id: id.data, clinic_id });
    return res.status(404).json({ error: 'Cirurgia não encontrada' });
  }

  const { data: enriched } = await supabaseAdmin
    .from('hub_surgeries')
    .select('*, hub_pets(name, species), hub_guardians(full_name)')
    .eq('id', id.data)
    .eq('clinic_id', clinic_id)
    .maybeSingle();
  const [responseRow] = await attachClinicalCaseSummaries([
    (enriched ?? data) as Record<string, unknown>,
  ]);

  const encounterId = (responseRow as { hub_encounter_id?: string | null }).hub_encounter_id
    ?? (existing as { hub_encounter_id?: string | null } | null)?.hub_encounter_id
    ?? null;
  const staffId = (responseRow as { hub_staff_member_id?: string | null }).hub_staff_member_id ?? null;
  if (encounterId && staffId) {
    await supabaseAdmin
      .from('hub_encounters')
      .update({ hub_staff_member_id: staffId })
      .eq('id', encounterId)
      .eq('clinic_id', clinic_id)
      .is('hub_staff_member_id', null);
  }

  if (patch.status === 'completed' && existing) {
    const ex = existing as Record<string, unknown>;
    const row = responseRow as Record<string, unknown>;
    await setLinkedAppointmentStatus({
      clinicId: clinic_id,
      appointmentId: ex.hub_appointment_id as string | null,
      status: 'done',
    });
    void recordTimelineEvent({
      clinic_id,
      pet_id: ex.pet_id as string,
      hub_case_id: (row.hub_case_id as string | null) ?? (ex.hub_case_id as string | null),
      hub_encounter_id:
        (row.hub_encounter_id as string | null) ?? (ex.hub_encounter_id as string | null),
      event_type: 'surgery_performed',
      ref_type: 'surgery',
      ref_id: id.data,
      title: `Cirurgia realizada: ${ex.title as string}`,
      created_by: ex.hub_staff_member_id as string | null,
    });
    // Concluir o procedimento NÃO encerra o encounter nem autoriza retirada.
  }

  // Liberação clínica ambulatorial (discharge_at): encerra o encounter se não houver
  // internação ativa no mesmo atendimento — sem fechar o caso clínico.
  const dischargeJustRegistered =
    Boolean(patch.discharge_at) &&
    !existingDischargeAt &&
    Boolean((responseRow as { discharge_at?: string | null }).discharge_at ?? patch.discharge_at);
  if (dischargeJustRegistered && existing) {
    const ex = existing as Record<string, unknown>;
    const row = responseRow as Record<string, unknown>;
    const linkedEncounterId =
      (row.hub_encounter_id as string | null) ?? (ex.hub_encounter_id as string | null);
    const petId = ex.pet_id as string;

    let hasActiveHospitalization = false;
    if (linkedEncounterId) {
      const { data: activeHosp } = await supabaseAdmin
        .from('hub_hospitalizations')
        .select('id')
        .eq('clinic_id', clinic_id)
        .eq('hub_encounter_id', linkedEncounterId)
        .eq('status', 'active')
        .limit(1)
        .maybeSingle();
      hasActiveHospitalization = Boolean(activeHosp);
    }
    if (!hasActiveHospitalization) {
      const { data: activeHospPet } = await supabaseAdmin
        .from('hub_hospitalizations')
        .select('id')
        .eq('clinic_id', clinic_id)
        .eq('pet_id', petId)
        .eq('status', 'active')
        .limit(1)
        .maybeSingle();
      hasActiveHospitalization = Boolean(activeHospPet);
    }

    if (linkedEncounterId && !hasActiveHospitalization) {
      const { data: enc } = await supabaseAdmin
        .from('hub_encounters')
        .select('id, status, completed_at, hub_appointment_id')
        .eq('id', linkedEncounterId)
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      const encApptId =
        ((enc as { hub_appointment_id?: string | null } | null)?.hub_appointment_id as string | null) ??
        null;
      const apptTerminal = await isAppointmentTerminalCancelled(clinic_id, encApptId);
      if (apptTerminal) {
        // Agenda cancelada/falta: não completar encounter nem abrir comanda.
      } else if (enc && !['completed', 'cancelled'].includes(String(enc.status ?? ''))) {
        const nowIso = new Date().toISOString();
        await supabaseAdmin
          .from('hub_encounters')
          .update({ status: 'completed', completed_at: nowIso })
          .eq('id', linkedEncounterId)
          .eq('clinic_id', clinic_id)
          .in('status', ['waiting', 'in_progress']);
        void syncOpenComandasAfterEncounterCompleted(clinic_id, linkedEncounterId);
      } else if (enc && enc.status === 'completed' && !enc.completed_at) {
        await supabaseAdmin
          .from('hub_encounters')
          .update({ completed_at: new Date().toISOString() })
          .eq('id', linkedEncounterId)
          .eq('clinic_id', clinic_id);
      }
    }

    void recordTimelineEvent({
      clinic_id,
      pet_id: petId,
      hub_case_id: (row.hub_case_id as string | null) ?? (ex.hub_case_id as string | null),
      hub_encounter_id: linkedEncounterId,
      event_type: 'note',
      ref_type: 'surgery',
      ref_id: id.data,
      title: `Alta cirúrgica: ${ex.title as string}`,
      created_by: ex.hub_staff_member_id as string | null,
    });

    const { scheduleReceptionSync } = await import('./receptionSync');
    scheduleReceptionSync(clinic_id, petId);
  }

  if (patch.status === 'cancelled' && existing) {
    await setLinkedAppointmentStatus({
      clinicId: clinic_id,
      appointmentId: (existing as { hub_appointment_id?: string | null }).hub_appointment_id,
      status: 'cancelled',
    });
  }

  let payables: Awaited<ReturnType<typeof listPayablesForSurgery>>['payables'] = [];
  const unitId =
    ((responseRow as { unit_id?: string | null }).unit_id as string | null) ??
    ((existing as { unit_id?: string | null }).unit_id as string | null) ??
    null;
  const surgeryTitle =
    ((responseRow as { title?: string }).title as string) ||
    ((existing as { title?: string }).title as string) ||
    'Cirurgia';

  if (rawTeamForSync && unitId) {
    const synced = await syncSurgeryTeamPayables({
      clinicId: clinic_id,
      unitId,
      surgeryId: id.data,
      surgeryTitle,
      team: rawTeamForSync,
      createdByUserId: req.user?.id ?? null,
    });
    if (synced.error && !String(synced.error).includes('hub_payables')) {
      return res.status(400).json({ error: synced.error, surgery: responseRow });
    }
    payables = synced.payables;
  } else {
    const listed = await listPayablesForSurgery(clinic_id, id.data);
    payables = listed.payables;
  }

  return res.json({
    surgery: responseRow,
    payables,
    ...(petDeathPending ? { pet_death_pending: petDeathPending } : {}),
  });
};

/** Alertas simples: vacinas com próxima dose nos próximos 30 dias. */
export const getHubClinicalAlerts = async (req: Request, res: Response) => {
  const clinic_id = uuidStr.safeParse(req.query.clinic_id);
  if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
  const today = new Date();
  const in30 = new Date(today);
  in30.setDate(in30.getDate() + 30);
  const todayStr = today.toISOString().slice(0, 10);
  const in30Str = in30.toISOString().slice(0, 10);
  const { data: vaccines, error } = await supabaseAdmin
    .from('hub_vaccination_records')
    .select('id, pet_id, vaccine_name, next_dose_at, hub_pets(name, deleted_at, deceased_at, death_invalidated_at)')
    .eq('clinic_id', clinic_id.data)
    .is('deleted_at', null)
    .not('next_dose_at', 'is', null)
    .gte('next_dose_at', todayStr)
    .lte('next_dose_at', in30Str);
  if (error) return res.status(500).json({ error: error.message });
  const { hasValidPetDeath } = await import('./petDeathService');
  const alerts = (vaccines ?? []).filter((v: Record<string, unknown>) => {
    const pet = v.hub_pets as {
      deleted_at?: string | null;
      deceased_at?: string | null;
      death_invalidated_at?: string | null;
    } | null;
    if (!pet) return true;
    if (pet.deleted_at) return false;
    return !hasValidPetDeath(pet);
  });
  return res.json({
    alerts: alerts.map((v: Record<string, unknown>) => ({
      type: 'vaccine_due',
      message: `Vacina ${v.vaccine_name} — próxima dose ${v.next_dose_at}`,
      pet_id: v.pet_id,
      pet: v.hub_pets,
    })),
  });
};
