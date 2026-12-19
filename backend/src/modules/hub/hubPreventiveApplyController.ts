import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import {
  findOpenClinicalPresenceForPet,
  openClinicalPresenceConflictPayload,
} from './hubClinicalOpenPresence';
import {
  assertClinicInventoryItem,
  assertClinicInventoryLot,
  validateLotStockForOut,
} from './hubInventoryStockUtils.js';
import { assertPetInClinic, assertStaffInClinic } from './hubTenantAsserts';
import { reversePreventiveRecordsForEncounter } from './hubPreventiveReversal';
import { normalizeServiceGroupSlug } from './appointmentBlockRules';

/** Import dinâmico evita ciclo routes → preventive → encounters/clinical → routes. */
async function loadOrchestrationHandlers() {
  const enc = await import('./hubEncountersController.js');
  const clinical = await import('./hubClinicalModulesController.js');
  return {
    createHubEncounter: enc.createHubEncounter,
    completeHubEncounter: enc.completeHubEncounter,
    patchHubEncounter: enc.patchHubEncounter,
    createHubVaccination: clinical.createHubVaccination,
    createHubDeworming: clinical.createHubDeworming,
  };
}

const uuidStr = z.string().uuid();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

type Captured = { statusCode: number; body: Record<string, unknown> };
type AuthUser = { id?: string; email?: string; role?: string };

/** Executa um handler Express e captura status + JSON (orquestração interna). */
async function invokeHandler(
  handler: (req: Request, res: Response) => unknown,
  opts: {
    user?: AuthUser;
    body?: Record<string, unknown>;
    params?: Record<string, string>;
    query?: Record<string, string>;
  },
): Promise<Captured> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (statusCode: number, body: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      resolve({ statusCode, body });
    };

    const fakeRes = {
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: Record<string, unknown>) {
        finish(this.statusCode || 200, payload ?? {});
        return this;
      },
      send(payload: unknown) {
        const body =
          payload && typeof payload === 'object'
            ? (payload as Record<string, unknown>)
            : { value: payload };
        finish(this.statusCode || 200, body);
        return this;
      },
    };

    const fakeReq = {
      user: opts.user,
      body: opts.body ?? {},
      params: opts.params ?? {},
      query: opts.query ?? {},
    } as unknown as Request;

    Promise.resolve(handler(fakeReq, fakeRes as unknown as Response)).catch((err: unknown) => {
      if (!settled) reject(err);
    });
  });
}

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function foldServiceName(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
}

/**
 * Resolve o serviço clínico do preventivo: o enviado pelo cliente, ou um item
 * coerente do catálogo (vacina/aplicação ou vermífugo). Não cai no primeiro nome.
 */
async function resolvePreventiveClinicalServiceTypeId(opts: {
  clinicId: string;
  kind: 'vaccine' | 'deworming';
  explicitId?: string | null;
}): Promise<{ id: string } | { error: string }> {
  if (opts.explicitId) {
    const { data } = await supabaseAdmin
      .from('hub_service_types')
      .select('id, service_group, active, deleted_at')
      .eq('id', opts.explicitId)
      .eq('clinic_id', opts.clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    const group = normalizeServiceGroupSlug(
      (data as { service_group?: string } | null)?.service_group,
    );
    const active = (data as { active?: boolean } | null)?.active !== false;
    if (!data || !active || !['clinica', 'internacao', 'cirurgia'].includes(group)) {
      return { error: 'O tipo de serviço deve ser da área Clínica, Internação ou Cirurgia.' };
    }
    return { id: opts.explicitId };
  }

  const { data, error } = await supabaseAdmin
    .from('hub_service_types')
    .select('id, name, service_group, active')
    .eq('clinic_id', opts.clinicId)
    .eq('service_group', 'clinica')
    .eq('active', true)
    .is('deleted_at', null);
  if (error) throw error;

  const rows = ((data ?? []) as Array<{ id: string; name: string }>).map((row) => ({
    id: row.id,
    name: foldServiceName(String(row.name ?? '')),
  }));

  const pick = (pred: (name: string) => boolean) => rows.find((row) => pred(row.name))?.id ?? null;

  const matched =
    opts.kind === 'vaccine'
      ? pick((name) => /^vacina\b/.test(name)) ||
        pick((name) => /antirrab/.test(name)) ||
        pick((name) => /aplica/.test(name)) ||
        pick((name) => /vacina/.test(name))
      : pick((name) => /vermifug/.test(name));

  if (matched) return { id: matched };

  return {
    error:
      opts.kind === 'vaccine'
        ? 'Cadastre um serviço clínico de vacinação (Vacina ou Aplicação) para aplicar o preventivo.'
        : 'Cadastre um serviço clínico de vermifugação para aplicar o preventivo.',
  };
}

async function cancelEncounterAndCase(opts: {
  clinicId: string;
  encounterId: string;
  caseId: string | null;
  cancelCase: boolean;
  user?: AuthUser;
  staffId?: string | null;
  patchHubEncounter: (req: Request, res: Response) => unknown;
}) {
  await invokeHandler(opts.patchHubEncounter, {
    user: opts.user,
    params: { id: opts.encounterId },
    body: {
      clinic_id: opts.clinicId,
      status: 'cancelled',
      hub_staff_member_id: opts.staffId ?? null,
    },
  });
  if (opts.cancelCase && opts.caseId) {
    await supabaseAdmin
      .from('hub_clinical_cases')
      .update({ status: 'cancelled' })
      .eq('id', opts.caseId)
      .eq('clinic_id', opts.clinicId)
      .eq('status', 'active')
      .is('deleted_at', null);
  }
}

/**
 * POST /clinical/preventive/apply
 * Um único request: valida estoque → cria atendimento → aplica vacina/vermífugo → conclui → resolve caso.
 * Qualquer falha após o create cancela atendimento (e caso novo) no servidor.
 */
export const applyHubPreventive = async (req: Request, res: Response) => {
  const {
    createHubEncounter,
    completeHubEncounter,
    patchHubEncounter,
    createHubVaccination,
    createHubDeworming,
  } = await loadOrchestrationHandlers();

  const parsed = z
    .object({
      clinic_id: uuidStr,
      pet_id: uuidStr,
      unit_id: uuidStr,
      guardian_id: uuidStr.optional().nullable(),
      hub_staff_member_id: uuidStr,
      kind: z.enum(['vaccine', 'deworming']),
      create_new_case: z.boolean().optional().default(true),
      hub_case_id: uuidStr.optional().nullable(),
      new_case_title: z.string().trim().max(500).optional().nullable(),
      clinical_notes: z.string().trim().max(8000).optional().nullable(),
      behavior_notes: z.string().trim().max(2000).optional().nullable(),
      weight_kg: z.number().positive().optional().nullable(),
      hub_inventory_item_id: uuidStr,
      hub_inventory_lot_id: uuidStr,
      hub_service_type_id: uuidStr.optional().nullable(),
      product_name: z.string().trim().min(1).max(200),
      batch_number: z.string().trim().max(120).optional().nullable(),
      next_dose_at: ymd.optional().nullable(),
      notes: z.string().trim().max(2000).optional().nullable(),
      administered_at: ymd.optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const b = parsed.data;

  if (!(await assertPetInClinic(b.clinic_id, b.pet_id))) {
    return res.status(400).json({ error: 'Pet inválido' });
  }
  if (!(await assertStaffInClinic(b.clinic_id, b.hub_staff_member_id))) {
    return res.status(400).json({ error: 'Veterinário inválido' });
  }

  // ── Preflight de estoque (antes de abrir atendimento) ─────────────────────
  const inventoryItem = await assertClinicInventoryItem(b.clinic_id, b.hub_inventory_item_id);
  if (!inventoryItem || !inventoryItem.active) {
    return res.status(400).json({ error: 'Item de estoque inválido ou inativo.' });
  }
  if (b.kind === 'vaccine' && String(inventoryItem.item_kind ?? '') !== 'vaccine') {
    return res.status(400).json({ error: 'Selecione um item de estoque do tipo vacina.' });
  }
  if (b.kind === 'deworming' && String(inventoryItem.item_kind ?? '') !== 'medication') {
    return res.status(400).json({ error: 'Vermífugo deve ser um item de estoque do tipo medicamento.' });
  }
  const inventoryLot = await assertClinicInventoryLot(b.clinic_id, b.hub_inventory_lot_id);
  if (!inventoryLot || inventoryLot.item_id !== b.hub_inventory_item_id) {
    return res.status(400).json({ error: 'Lote inválido para o item selecionado.' });
  }
  const stockErr = await validateLotStockForOut(
    b.clinic_id,
    b.hub_inventory_item_id,
    b.hub_inventory_lot_id,
    1,
  );
  if (stockErr) return res.status(400).json({ error: stockErr });

  let preventiveServiceTypeId: string;
  try {
    const resolved = await resolvePreventiveClinicalServiceTypeId({
      clinicId: b.clinic_id,
      kind: b.kind,
      explicitId: b.hub_service_type_id,
    });
    if ('error' in resolved) {
      return res.status(400).json({ error: resolved.error });
    }
    preventiveServiceTypeId = resolved.id;
  } catch (resolveErr: unknown) {
    return res.status(500).json({
      error: (resolveErr as Error)?.message || 'Erro ao resolver o serviço clínico do preventivo.',
    });
  }

  // ── Presença aberta: cancela preventivo órfão; bloqueia outro clínico ──────
  const open = await findOpenClinicalPresenceForPet({
    clinicId: b.clinic_id,
    petId: b.pet_id,
  });
  if (open?.kind === 'encounter') {
    const { data: encRow } = await supabaseAdmin
      .from('hub_encounters')
      .select('id, chief_complaint, encounter_type, hub_case_id')
      .eq('id', open.id)
      .eq('clinic_id', b.clinic_id)
      .maybeSingle();
    const cc = String((encRow as { chief_complaint?: string } | null)?.chief_complaint ?? '').toLowerCase();
    const et = String((encRow as { encounter_type?: string } | null)?.encounter_type ?? '');
    const isPreventive =
      (et === 'procedure' && /vacina|vermifug|preventivo/.test(cc)) ||
      /vacina|vermifug|preventivo/.test(cc);
    if (isPreventive) {
      await cancelEncounterAndCase({
        clinicId: b.clinic_id,
        encounterId: open.id,
        caseId: (encRow as { hub_case_id?: string | null } | null)?.hub_case_id ?? null,
        cancelCase: true,
        user: req.user as AuthUser | undefined,
        staffId: b.hub_staff_member_id,
        patchHubEncounter,
      });
    } else {
      return res.status(409).json(await openClinicalPresenceConflictPayload(b.clinic_id, open));
    }
  } else if (open?.kind === 'appointment') {
    return res.status(409).json(await openClinicalPresenceConflictPayload(b.clinic_id, open));
  }

  const chiefComplaint = b.kind === 'vaccine' ? 'Vacinação' : 'Vermifugação';
  const caseTitle =
    b.new_case_title?.trim() ||
    (b.kind === 'vaccine' ? 'Preventivo — vacinação' : 'Preventivo — vermifugação');

  const createBody: Record<string, unknown> = {
    clinic_id: b.clinic_id,
    pet_id: b.pet_id,
    unit_id: b.unit_id,
    guardian_id: b.guardian_id ?? null,
    hub_staff_member_id: b.hub_staff_member_id,
    hub_service_type_id: preventiveServiceTypeId,
    encounter_type: 'procedure',
    chief_complaint: chiefComplaint,
    summary_notes: b.clinical_notes ?? null,
  };
  if (b.create_new_case !== false && !b.hub_case_id) {
    createBody.create_new_case = true;
    createBody.new_case_title = caseTitle;
  } else if (b.hub_case_id) {
    createBody.hub_case_id = b.hub_case_id;
  } else {
    createBody.create_new_case = true;
    createBody.new_case_title = caseTitle;
  }

  const authUser = req.user as AuthUser | undefined;
  const created = await invokeHandler(createHubEncounter, {
    user: authUser,
    body: createBody,
  });
  if (created.statusCode >= 400) {
    return res.status(created.statusCode).json(created.body);
  }

  const encounter = (created.body.encounter ?? {}) as {
    id?: string;
    hub_case_id?: string | null;
  };
  const encounterId = encounter.id;
  const caseId = encounter.hub_case_id ?? b.hub_case_id ?? null;
  const createdNewCase = Boolean(createBody.create_new_case);

  if (!encounterId) {
    return res.status(500).json({ error: 'Atendimento criado sem id.' });
  }

  try {
    // Anamnese mínima best-effort
    const anamnesis: Record<string, unknown> = { chief_complaint_detail: chiefComplaint };
    if (b.behavior_notes) anamnesis.behavior = b.behavior_notes;
    const physical_exam: Record<string, unknown> = {};
    if (b.weight_kg != null) physical_exam.weight_kg = b.weight_kg;
    if (b.clinical_notes) physical_exam.notes = b.clinical_notes;
    await invokeHandler(patchHubEncounter, {
      user: authUser,
      params: { id: encounterId },
      body: {
        clinic_id: b.clinic_id,
        hub_staff_member_id: b.hub_staff_member_id,
        expected_revision: 0,
        chief_complaint: chiefComplaint,
        summary_notes: b.clinical_notes ?? null,
        anamnesis,
        ...(Object.keys(physical_exam).length ? { physical_exam } : {}),
      },
    });

    const administered_at = b.administered_at ?? todayYmd();
    const applyBody: Record<string, unknown> = {
      clinic_id: b.clinic_id,
      pet_id: b.pet_id,
      hub_encounter_id: encounterId,
      hub_case_id: caseId,
      hub_staff_member_id: b.hub_staff_member_id,
      batch_number: b.batch_number ?? null,
      administered_at,
      next_dose_at: b.next_dose_at ?? null,
      notes: b.notes ?? null,
      hub_inventory_item_id: b.hub_inventory_item_id,
      hub_inventory_lot_id: b.hub_inventory_lot_id,
    };

    const applied =
      b.kind === 'vaccine'
        ? await invokeHandler(createHubVaccination, {
            user: authUser,
            body: {
              ...applyBody,
              vaccine_name: b.product_name,
              source: 'in_clinic',
            },
          })
        : await invokeHandler(createHubDeworming, {
            user: authUser,
            body: {
              ...applyBody,
              product_name: b.product_name,
            },
          });

    if (applied.statusCode >= 400) {
      const errMsg =
        typeof applied.body.error === 'string'
          ? applied.body.error
          : 'Erro ao registrar preventivo no estoque.';
      throw Object.assign(new Error(errMsg), { status: applied.statusCode, body: applied.body });
    }

    const completed = await invokeHandler(completeHubEncounter, {
      user: authUser,
      params: { id: encounterId },
      body: { clinic_id: b.clinic_id, changed_by: b.hub_staff_member_id },
    });
    if (completed.statusCode >= 400) {
      const errMsg =
        typeof completed.body.error === 'string'
          ? completed.body.error
          : 'Erro ao concluir o atendimento preventivo.';
      throw Object.assign(new Error(errMsg), { status: completed.statusCode, body: completed.body });
    }

    if (createdNewCase && caseId) {
      await supabaseAdmin
        .from('hub_clinical_cases')
        .update({ status: 'resolved' })
        .eq('id', caseId)
        .eq('clinic_id', b.clinic_id)
        .is('deleted_at', null);
    }

    return res.status(201).json({
      encounter: completed.body.encounter ?? created.body.encounter,
      vaccination: b.kind === 'vaccine' ? applied.body.vaccination : undefined,
      deworming: b.kind === 'deworming' ? applied.body.deworming : undefined,
      case_id: caseId,
      kind: b.kind,
    });
  } catch (e: unknown) {
    try {
      // Rollback técnico antes da conclusão: erro de lançamento -> devolve estoque vendável.
      await reversePreventiveRecordsForEncounter({
        clinicId: b.clinic_id,
        encounterId,
        actorUserId: authUser?.id ?? null,
        reason: 'Rollback da vacina/vermifugação rápida',
        stockDisposition: 'entry_error',
      });
    } catch {
      /* ignore rollback secondary errors */
    }
    try {
      await cancelEncounterAndCase({
        clinicId: b.clinic_id,
        encounterId,
        caseId,
        cancelCase: createdNewCase,
        user: authUser,
        staffId: b.hub_staff_member_id,
        patchHubEncounter,
      });
    } catch {
      /* ignore rollback secondary errors */
    }
    const err = e as Error & { status?: number; body?: Record<string, unknown> };
    if (err.body && err.status) {
      return res.status(err.status).json({
        ...err.body,
        error:
          (typeof err.body.error === 'string' ? err.body.error : err.message) +
          ' O atendimento preventivo foi cancelado automaticamente.',
      });
    }
    return res.status(400).json({
      error: `${err.message || 'Erro ao aplicar preventivo'} O atendimento preventivo foi cancelado automaticamente.`,
    });
  }
};
