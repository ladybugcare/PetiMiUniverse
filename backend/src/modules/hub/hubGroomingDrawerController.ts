import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import {
  mergeGroomingChecklistState,
  parseChecklistTemplateItems,
  resolveSessionChecklistTemplate,
  type ChecklistTemplateItem,
} from './groomingChecklistDefaults';
import { loadServiceGroupChecklistTemplateItems } from './hubServiceGroupChecklistController';
import { buildGroomingDisplayTags } from './groomingPetTags';
import { HUB_DAY_BOARD_PET_SELECT } from './hubDayBoardPets';
import { isGroomingServiceOperationallyDone } from './groomingStages';
import { ensureGroomingAppointmentLinesExecuted } from './groomingExecution';
import { backfillServiceExecutorCommissionStaff } from './hubCommissionAccrual';
import {
  resolveServiceLinePricing,
  type HubQuotePricingVariantInput,
} from './hubPricingResolve';
import { parsePricingMatrixJson } from './hubServiceTypesPricingMatrix';

const uuidStr = z.string().uuid();
const GROOMING_SERVICE_GROUP = 'banho_tosa';

const pricingVariantSchema = z
  .object({
    period: z.enum(['full_day', 'half_day']).optional(),
    consult_type: z.enum(['padrao', 'retorno']).optional(),
    km_tier_index: z.number().int().min(0).optional(),
    custom_tier_index: z.number().int().min(0).optional(),
  })
  .strict()
  .optional()
  .nullable();

function todayYmdSaoPaulo(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function tierLabelFromMatrix(pricingMatrix: unknown, variant: HubQuotePricingVariantInput | null): string | null {
  const parsed = parsePricingMatrixJson(pricingMatrix);
  if (!parsed || typeof parsed !== 'object' || 'error' in parsed) return null;
  const matrix = parsed;
  if (matrix.kind === 'personalizado' && typeof variant?.custom_tier_index === 'number') {
    const tier = matrix.tiers[variant.custom_tier_index];
    const label = tier?.label?.trim();
    return label || `Opção ${variant.custom_tier_index + 1}`;
  }
  if (matrix.kind === 'km_banda' && typeof variant?.km_tier_index === 'number') {
    const tier = matrix.tiers[variant.km_tier_index];
    const label = tier?.label?.trim();
    return label || `Faixa ${variant.km_tier_index + 1}`;
  }
  return null;
}

const SESSION_SELECT = `
  id, clinic_id, unit_id, pet_id, guardian_id, hub_appointment_id, hub_staff_member_id,
  grooming_stage, priority, checked_in_at, started_at, ready_at, delivered_at, closed_at,
  paused_at,
  tutor_notes_snapshot, operational_notes, checklist, created_at, updated_at
`;

async function loadGroupChecklistTemplateItems(clinicId: string): Promise<ChecklistTemplateItem[]> {
  return loadServiceGroupChecklistTemplateItems(clinicId, GROOMING_SERVICE_GROUP);
}

async function loadServiceTypeChecklistOverrides(
  clinicId: string,
  serviceTypeIds: string[],
): Promise<Array<ChecklistTemplateItem[] | null>> {
  if (serviceTypeIds.length === 0) return [];
  const { data, error } = await supabaseAdmin
    .from('hub_service_types')
    .select('id, checklist_items')
    .eq('clinic_id', clinicId)
    .in('id', serviceTypeIds)
    .is('deleted_at', null);
  if (error) {
    // Coluna ausente (migração 116) → herda só o grupo.
    if (String(error.message ?? '').includes('checklist_items')) return serviceTypeIds.map(() => null);
    console.error('[grooming drawer] checklist_items', error);
    return serviceTypeIds.map(() => null);
  }
  const byId = new Map(
    (data ?? []).map((row) => {
      const raw = (row as { checklist_items?: unknown }).checklist_items;
      const parsed = raw == null ? null : parseChecklistTemplateItems(raw);
      return [row.id as string, parsed] as const;
    }),
  );
  return serviceTypeIds.map((id) => byId.get(id) ?? null);
}

export async function resolveDrawerChecklistTemplate(
  clinicId: string,
  serviceTypeIds: string[],
): Promise<ChecklistTemplateItem[]> {
  const groupTemplate = await loadGroupChecklistTemplateItems(clinicId);
  const overrides = await loadServiceTypeChecklistOverrides(clinicId, serviceTypeIds);
  return resolveSessionChecklistTemplate({ groupTemplate, serviceTypeOverrides: overrides });
}

export async function groomingParentTypeIdsForAppointment(
  clinicId: string,
  appointmentId: string,
  groomingTypeSet: Set<string>,
): Promise<string[]> {
  const { data: appt } = await supabaseAdmin
    .from('hub_appointments')
    .select('hub_service_type_id')
    .eq('id', appointmentId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  const { data: lines } = await supabaseAdmin
    .from('hub_appointment_services')
    .select('hub_service_type_id')
    .eq('appointment_id', appointmentId)
    .order('order_index', { ascending: true });
  const ids = new Set<string>();
  if (appt?.hub_service_type_id && groomingTypeSet.has(appt.hub_service_type_id as string)) {
    ids.add(appt.hub_service_type_id as string);
  }
  for (const l of lines ?? []) {
    const sid = (l as { hub_service_type_id: string }).hub_service_type_id;
    if (groomingTypeSet.has(sid)) ids.add(sid);
  }
  return [...ids];
}

export async function getGroomingTypeIdSet(clinicId: string): Promise<Set<string>> {
  const { data, error } = await supabaseAdmin
    .from('hub_service_types')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('service_group', GROOMING_SERVICE_GROUP)
    .is('deleted_at', null);
  if (error) throw error;
  return new Set((data ?? []).map((r: { id: string }) => r.id));
}

export async function listRequestableGroomingServices(
  clinicId: string,
  excludeTypeIds: string[],
): Promise<
  Array<{ id: string; name: string; is_addon: boolean; sale_amount: number | null; pricing_matrix: unknown }>
> {
  const excluded = new Set(excludeTypeIds);
  const { data: types, error } = await supabaseAdmin
    .from('hub_service_types')
    .select('id, name, sale_amount, is_addon, pricing_matrix')
    .eq('clinic_id', clinicId)
    .eq('service_group', GROOMING_SERVICE_GROUP)
    .is('deleted_at', null)
    .order('name', { ascending: true });
  if (error) throw error;
  return (types ?? [])
    .filter((t) => !excluded.has(t.id as string))
    .map((t) => ({
      id: t.id as string,
      name: String(t.name),
      is_addon: t.is_addon === true,
      sale_amount: t.sale_amount != null ? Number(t.sale_amount) : null,
      pricing_matrix: t.pricing_matrix ?? null,
    }))
    .sort((a, b) => Number(a.is_addon) - Number(b.is_addon) || a.name.localeCompare(b.name, 'pt-BR'));
}

export async function listAvailableAddonsForParents(
  clinicId: string,
  parentServiceTypeIds: string[],
): Promise<Array<{ id: string; name: string; sale_amount: number | null; pricing_matrix: unknown }>> {
  const [{ data: links }, { data: addonTypes, error: addonListErr }] = await Promise.all([
    supabaseAdmin
      .from('hub_service_group_addons')
      .select('addon_service_type_id')
      .eq('clinic_id', clinicId)
      .eq('service_group_slug', GROOMING_SERVICE_GROUP),
    supabaseAdmin
      .from('hub_service_types')
      .select('id, name, sale_amount, pricing_matrix')
      .eq('clinic_id', clinicId)
      .eq('service_group', GROOMING_SERVICE_GROUP)
      .eq('is_addon', true)
      .is('deleted_at', null)
      .order('name', { ascending: true }),
  ]);
  if (addonListErr) throw addonListErr;

  // União: vínculos do grupo + órfãos (is_addon no grupo sem linha em hub_service_group_addons).
  const candidateIds = [
    ...new Set([
      ...(links ?? []).map((l) => l.addon_service_type_id as string),
      ...(addonTypes ?? []).map((t) => t.id as string),
    ]),
  ];
  if (candidateIds.length === 0) return [];

  /** Opt-out: sem linha de disponibilidade = disponível (igual ao painel de cadastro). */
  let allowedIds = candidateIds;
  if (parentServiceTypeIds.length > 0) {
    const { data: avRows, error: avErr } = await supabaseAdmin
      .from('hub_service_type_addon_availability')
      .select('addon_service_type_id, is_available')
      .in('parent_service_type_id', parentServiceTypeIds)
      .in('addon_service_type_id', candidateIds);
    if (avErr) throw avErr;

    const denied = new Set<string>();
    const explicitOk = new Set<string>();
    for (const row of avRows ?? []) {
      const addonId = row.addon_service_type_id as string;
      if (row.is_available === true) explicitOk.add(addonId);
      else denied.add(addonId);
    }
    allowedIds = candidateIds.filter((id) => explicitOk.has(id) || !denied.has(id));
  }

  if (allowedIds.length === 0) return [];

  const allowedSet = new Set(allowedIds);
  return (addonTypes ?? [])
    .filter((t) => allowedSet.has(t.id as string))
    .map((t) => ({
      id: t.id as string,
      name: String(t.name),
      sale_amount: t.sale_amount != null ? Number(t.sale_amount) : null,
      pricing_matrix: t.pricing_matrix ?? null,
    }));
}

/** GET /grooming/sessions/:id/drawer */
export const getHubGroomingSessionDrawer = async (req: Request, res: Response) => {
  try {
    const id = uuidStr.safeParse(req.params.id);
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    if (!id.success || !clinic_id.success) {
      return res.status(400).json({ error: 'id e clinic_id são obrigatórios' });
    }

    const { data: session, error: sErr } = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select(SESSION_SELECT)
      .eq('id', id.data)
      .eq('clinic_id', clinic_id.data)
      .is('deleted_at', null)
      .maybeSingle();
    if (sErr) return res.status(500).json({ error: sErr.message });
    if (!session) return res.status(404).json({ error: 'Sessão não encontrada' });

    const petId = session.pet_id as string;
    const unitId = session.unit_id as string | null;

    const [groomingSet, petRes, flagsRes, lastVisitRes, extrasRes] = await Promise.all([
      getGroomingTypeIdSet(clinic_id.data),
      supabaseAdmin
        .from('hub_pets')
        .select(HUB_DAY_BOARD_PET_SELECT)
        .eq('id', petId)
        .maybeSingle(),
      supabaseAdmin
        .from('hub_pet_clinical_flags')
        .select('flag_key, label')
        .eq('clinic_id', clinic_id.data)
        .eq('pet_id', petId)
        .eq('active', true)
        .is('deleted_at', null)
        .order('flag_key'),
      supabaseAdmin
        .from('hub_grooming_sessions')
        .select('closed_at')
        .eq('clinic_id', clinic_id.data)
        .eq('pet_id', petId)
        .neq('id', id.data)
        .not('closed_at', 'is', null)
        .is('deleted_at', null)
        .order('closed_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabaseAdmin
        .from('hub_grooming_session_extras')
        .select('id, hub_service_type_id, name_snapshot, sale_amount_snapshot, created_at')
        .eq('hub_grooming_session_id', id.data)
        .eq('clinic_id', clinic_id.data)
        .is('deleted_at', null)
        .order('created_at', { ascending: true }),
    ]);

    const pet = petRes.data;
    const allTags = buildGroomingDisplayTags(
      (flagsRes.data ?? []) as Array<{ flag_key: string; label: string }>,
      (pet as { notes?: string; behavior_tags?: string[] | null } | null)?.notes,
      (pet as { behavior_tags?: string[] | null } | null)?.behavior_tags,
    );

    let appointment_lines: Array<{
      id: string;
      hub_service_type_id: string;
      name: string;
      duration_minutes: number | null;
      executed_at: string | null;
      sale_amount_applied: number | null;
    }> = [];
    let parentIds: string[] = [];

    const apptId = session.hub_appointment_id as string | null;
    if (apptId) {
      // Sessões já em Pronto com linhas sem executed_at (legado): cura ao abrir o drawer.
      if (isGroomingServiceOperationallyDone(String(session.grooming_stage ?? ''))) {
        try {
          await ensureGroomingAppointmentLinesExecuted({
            clinicId: clinic_id.data,
            appointmentId: apptId,
            executedByStaffId: (session.hub_staff_member_id as string | null) ?? null,
          });
        } catch (healErr) {
          console.error('ensureGroomingAppointmentLinesExecuted drawer heal', id.data, healErr);
        }
      }
      parentIds = await groomingParentTypeIdsForAppointment(clinic_id.data, apptId, groomingSet);
      const { data: lineRows, error: lErr } = await supabaseAdmin
        .from('hub_appointment_services')
        .select(
          'id, hub_service_type_id, duration_minutes, executed_at, sale_amount_applied, order_index',
        )
        .eq('appointment_id', apptId)
        .order('order_index', { ascending: true });
      if (lErr) return res.status(500).json({ error: lErr.message });

      const stIds = [...new Set((lineRows ?? []).map((r) => (r as { hub_service_type_id: string }).hub_service_type_id))];
      const { data: sts } = await supabaseAdmin
        .from('hub_service_types')
        .select('id, name, service_group, default_duration_minutes')
        .in('id', stIds);
      const stMap = new Map((sts ?? []).map((s) => [s.id as string, s as Record<string, unknown>]));

      appointment_lines = (lineRows ?? [])
        .map((row) => {
          const r = row as {
            id: string;
            hub_service_type_id: string;
            duration_minutes: number;
            executed_at: string | null;
            sale_amount_applied: number | null;
          };
          const st = stMap.get(r.hub_service_type_id);
          if (!st || String(st.service_group) !== GROOMING_SERVICE_GROUP) return null;
          return {
            id: r.id,
            hub_service_type_id: r.hub_service_type_id,
            name: String(st.name),
            duration_minutes: (st.default_duration_minutes as number | null) ?? r.duration_minutes,
            executed_at: r.executed_at ?? null,
            sale_amount_applied: r.sale_amount_applied != null ? Number(r.sale_amount_applied) : null,
          };
        })
        .filter(Boolean) as typeof appointment_lines;
    }

    const checklistTypeIds =
      parentIds.length > 0
        ? parentIds
        : [...new Set(appointment_lines.map((l) => l.hub_service_type_id))];
    const templateItems = await resolveDrawerChecklistTemplate(clinic_id.data, checklistTypeIds);
    const checklist = mergeGroomingChecklistState(
      session.checklist as Record<string, { done?: boolean }> | null,
      templateItems,
    );

    const available_addons = await listAvailableAddonsForParents(clinic_id.data, parentIds);
    const alreadyOnSession = [
      ...appointment_lines.map((l) => l.hub_service_type_id),
      ...((extrasRes.data ?? []) as Array<{ hub_service_type_id?: string }>).map((e) =>
        String(e.hub_service_type_id ?? ''),
      ),
    ].filter(Boolean);
    const requestable_services = await listRequestableGroomingServices(clinic_id.data, alreadyOnSession);

    return res.json({
      session,
      pet,
      checklist_template: templateItems,
      checklist,
      clinical_tags: allTags,
      last_grooming_closed_at: (lastVisitRes.data as { closed_at?: string } | null)?.closed_at ?? null,
      appointment_lines,
      extras: extrasRes.data ?? [],
      available_addons,
      requestable_services,
    });
  } catch (e: unknown) {
    console.error('getHubGroomingSessionDrawer', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao carregar drawer' });
  }
};

const postExtraSchema = z
  .object({
    clinic_id: uuidStr,
    hub_service_type_id: uuidStr,
    created_by_staff_id: uuidStr.optional().nullable(),
    pricing_variant: pricingVariantSchema,
  })
  .strict();

/** POST /grooming/sessions/:id/extras */
export const postHubGroomingSessionExtra = async (req: Request, res: Response) => {
  try {
    const id = uuidStr.safeParse(req.params.id);
    const parsed = postExtraSchema.safeParse(req.body);
    if (!id.success || !parsed.success) return res.status(400).json({ error: parsed.success ? id.error : parsed.error.flatten() });
    const result = await insertGroomingSessionExtra({
      clinicId: parsed.data.clinic_id,
      sessionId: id.data,
      hubServiceTypeId: parsed.data.hub_service_type_id,
      staffId: parsed.data.created_by_staff_id ?? null,
      pricingVariant: (parsed.data.pricing_variant as HubQuotePricingVariantInput | null | undefined) ?? null,
    });
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    // Sincroniza comanda aberta (se existir) para refletir o novo adicional —
    // seguro mesmo com sessão ainda aberta, pois buildDesiredComandaSnapshot ignora
    // extras quando a sessão não está fechada.
    try {
      const { syncOpenComandasAfterGroomingClosed } = await import('./hubComandasController.js');
      await syncOpenComandasAfterGroomingClosed(parsed.data.clinic_id, id.data);
    } catch (err) {
      console.warn('postHubGroomingSessionExtra sync', (err as Error)?.message);
    }
    return res.status(201).json({ extra: result.extra });
  } catch (e: unknown) {
    console.error('postHubGroomingSessionExtra', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao adicionar adicional' });
  }
};

export async function insertGroomingSessionExtra(opts: {
  clinicId: string;
  sessionId: string;
  hubServiceTypeId: string;
  staffId: string | null;
  pricingVariant?: HubQuotePricingVariantInput | null;
}): Promise<{ ok: true; extra: unknown } | { ok: false; status: number; error: string }> {
  const {
    clinicId: clinic_id,
    sessionId,
    hubServiceTypeId: hub_service_type_id,
    staffId,
    pricingVariant = null,
  } = opts;
  const { data: session, error: sErr } = await supabaseAdmin
    .from('hub_grooming_sessions')
    .select('id, hub_appointment_id, unit_id, pet_id')
    .eq('id', sessionId)
    .eq('clinic_id', clinic_id)
    .is('deleted_at', null)
    .maybeSingle();
  if (sErr) return { ok: false, status: 500, error: sErr.message };
  if (!session) return { ok: false, status: 404, error: 'Sessão não encontrada' };

  const { data: addonType, error: aErr } = await supabaseAdmin
    .from('hub_service_types')
    .select(
      'id, name, sale_amount, cost_amount, pricing_matrix, is_addon, clinic_id, deleted_at, service_group',
    )
    .eq('id', hub_service_type_id)
    .maybeSingle();
  if (aErr) return { ok: false, status: 500, error: aErr.message };
  if (!addonType || addonType.clinic_id !== clinic_id || addonType.deleted_at) {
    return { ok: false, status: 400, error: 'Tipo de serviço inválido para adicional' };
  }
  if (String(addonType.service_group) !== GROOMING_SERVICE_GROUP) {
    return { ok: false, status: 400, error: 'Só serviços de Banho & Tosa podem ser lançados aqui' };
  }

  const groomingSet = await getGroomingTypeIdSet(clinic_id);
  let parentIds: string[] = [];
  const apptId = session.hub_appointment_id as string | null;
  if (apptId) {
    parentIds = await groomingParentTypeIdsForAppointment(clinic_id, apptId, groomingSet);
  }

  if (addonType.is_addon === true) {
    const available = await listAvailableAddonsForParents(clinic_id, parentIds);
    if (!available.some((a) => a.id === hub_service_type_id)) {
      return { ok: false, status: 400, error: 'Este adicional não está disponível para esta sessão' };
    }
  } else if (!groomingSet.has(hub_service_type_id)) {
    return { ok: false, status: 400, error: 'Tipo de serviço inválido para adicional' };
  }

  let petFields = { size_tier: '', birth_date: null as string | null, coat_type: null as string | null };
  const petId = session.pet_id as string | null;
  if (petId) {
    const { data: pet } = await supabaseAdmin
      .from('hub_pets')
      .select('size_tier, birth_date, coat_type')
      .eq('id', petId)
      .maybeSingle();
    if (pet) {
      petFields = {
        size_tier: String(pet.size_tier ?? ''),
        birth_date: (pet.birth_date as string | null) ?? null,
        coat_type: (pet.coat_type as string | null) ?? null,
      };
    }
  }

  const priced = resolveServiceLinePricing({
    serviceType: {
      id: addonType.id as string,
      service_group: String(addonType.service_group),
      pricing_matrix: addonType.pricing_matrix,
      cost_amount: Number(addonType.cost_amount ?? 0),
      sale_amount: Number(addonType.sale_amount ?? 0),
    },
    pet: petFields,
    appointmentDateYmd: todayYmdSaoPaulo(),
    puppyMaxMonths: 0,
    overrideTier: null,
    overrideCoatType: null,
    pricing_variant: pricingVariant,
  });

  const tierLabel = tierLabelFromMatrix(addonType.pricing_matrix, priced.pricing_variant);
  const baseName = String(addonType.name);
  const nameSnapshot = tierLabel ? `${baseName} · ${tierLabel}` : baseName;
  const saleSnap = priced.sale;

  const { data: row, error: insErr } = await supabaseAdmin
    .from('hub_grooming_session_extras')
    .insert({
      clinic_id,
      hub_grooming_session_id: sessionId,
      hub_service_type_id,
      parent_service_type_id: parentIds[0] ?? null,
      name_snapshot: nameSnapshot,
      sale_amount_snapshot: saleSnap,
      created_by_staff_id: staffId,
    })
    .select('id, hub_service_type_id, name_snapshot, sale_amount_snapshot, created_at')
    .single();
  if (insErr) return { ok: false, status: 500, error: insErr.message };
  return { ok: true, extra: row };
}

const patchLineSchema = z
  .object({
    clinic_id: uuidStr,
    executed: z.boolean(),
    executed_by_staff_id: uuidStr.optional().nullable(),
  })
  .strict();

/** PATCH /grooming/appointment-service-lines/:lineId */
export const patchHubGroomingAppointmentServiceLine = async (req: Request, res: Response) => {
  try {
    const lineId = uuidStr.safeParse(req.params.lineId);
    const parsed = patchLineSchema.safeParse(req.body);
    if (!lineId.success || !parsed.success) {
      return res.status(400).json({ error: 'lineId e body inválidos' });
    }
    const { clinic_id, executed, executed_by_staff_id } = parsed.data;

    const { data: line, error: lErr } = await supabaseAdmin
      .from('hub_appointment_services')
      .select('id, appointment_id')
      .eq('id', lineId.data)
      .maybeSingle();
    if (lErr) return res.status(500).json({ error: lErr.message });
    if (!line) return res.status(404).json({ error: 'Linha não encontrada' });

    const { data: appt, error: aErr } = await supabaseAdmin
      .from('hub_appointments')
      .select('id, clinic_id')
      .eq('id', line.appointment_id as string)
      .maybeSingle();
    if (aErr) return res.status(500).json({ error: aErr.message });
    if (!appt || appt.clinic_id !== clinic_id) return res.status(403).json({ error: 'Agendamento inválido' });

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = {
      executed_at: executed ? now : null,
      executed_by_staff_id: executed ? executed_by_staff_id ?? null : null,
    };

    const { data: updated, error: uErr } = await supabaseAdmin
      .from('hub_appointment_services')
      .update(patch)
      .eq('id', lineId.data)
      .select('id, appointment_id, hub_service_type_id, executed_at, executed_by_staff_id')
      .maybeSingle();
    if (uErr) return res.status(500).json({ error: uErr.message });

    if (executed && executed_by_staff_id) {
      try {
        await backfillServiceExecutorCommissionStaff(clinic_id, [lineId.data], executed_by_staff_id);
      } catch (bfErr) {
        console.error('[hubGroomingDrawer] backfillServiceExecutorCommissionStaff', bfErr);
      }
    }

    return res.json({ line: updated });
  } catch (e: unknown) {
    console.error('patchHubGroomingAppointmentServiceLine', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao atualizar linha' });
  }
};
