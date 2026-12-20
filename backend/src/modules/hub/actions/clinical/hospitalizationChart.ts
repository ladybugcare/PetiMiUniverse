import { supabaseAdmin } from '../../../../config/supabase';
import {
  formatDoseLabel,
  hmInSp,
  isDoseOverdue,
  todayYmdSp,
} from '../../hospitalizationMedPlan';
import { reconcileHospitalizationMedDoses } from '../../hospitalizationMedPlanService';
import type { ActionContext, ActionResult } from '../types';
import {
  formatHospitalizationAdmittedAt,
  listActiveHospitalizationCensus,
  type HospitalizationCensusItem,
} from './hospitalizationCensus';

const EVENT_KIND_LABEL: Record<string, string> = {
  vital: 'Sinais vitais',
  medication: 'Medicação',
  feeding: 'Alimentação',
  fluid: 'Fluidoterapia',
  nursing: 'Enfermagem',
  note: 'Nota',
};

const ORDER_STATUS_LABEL: Record<string, string> = {
  active: 'Ativa',
  suspended: 'Suspensa',
};

const DOSE_STATUS_LABEL: Record<string, string> = {
  pending: 'Pendente',
  administered: 'Administrada',
  not_administered: 'Não administrada',
};

type EventRow = {
  id: string;
  kind: string;
  recorded_at: string;
  payload?: Record<string, unknown> | null;
};

type OrderRow = {
  id: string;
  status: string;
  current_version_id?: string | null;
};

type VersionRow = {
  id: string;
  order_id: string;
  medication_name?: string | null;
  presentation?: string | null;
  dose_value?: number | string | null;
  dose_unit?: string | null;
  route?: string | null;
  schedule_kind?: string | null;
  times?: string[] | null;
  interval_hours?: number | string | null;
  instructions?: string | null;
};

type DoseRow = {
  id: string;
  order_id: string;
  order_version_id: string;
  status: string;
  scheduled_for: string;
  task_date?: string | null;
};

function text(value: unknown): string | null {
  if (value == null) return null;
  const next = String(value).trim();
  return next || null;
}

export function summarizeHospitalizationEvent(row: EventRow): {
  kind: string;
  kind_label: string;
  recorded_at: string;
  recorded_label: string | null;
  summary: string;
} {
  const payload = row.payload ?? {};
  const kindLabel = EVENT_KIND_LABEL[row.kind] ?? row.kind;
  let summary = kindLabel;
  if (row.kind === 'vital') {
    const bits = [
      text(payload.temperature_c) ? `${payload.temperature_c} °C` : null,
      text(payload.heart_rate) ? `FC ${payload.heart_rate}` : null,
      text(payload.respiratory_rate) ? `FR ${payload.respiratory_rate}` : null,
      text(payload.weight_kg) ? `${payload.weight_kg} kg` : null,
    ].filter(Boolean);
    summary = bits.length ? bits.join(' · ') : kindLabel;
  } else if (row.kind === 'medication') {
    summary = [text(payload.medication_name), text(payload.dosage), text(payload.route)].filter(Boolean).join(' · ') || kindLabel;
  } else if (row.kind === 'feeding') {
    summary = [text(payload.food_type), text(payload.amount_g) ? `${payload.amount_g} g` : null, text(payload.accepted)]
      .filter(Boolean)
      .join(' · ') || kindLabel;
  } else if (row.kind === 'fluid') {
    summary = [text(payload.fluid_type), text(payload.volume_ml) ? `${payload.volume_ml} ml` : null, text(payload.rate_ml_h) ? `${payload.rate_ml_h} ml/h` : null]
      .filter(Boolean)
      .join(' · ') || kindLabel;
  } else if (row.kind === 'nursing') {
    summary = text(payload.procedure) || kindLabel;
  } else if (row.kind === 'note') {
    summary = text(payload.text) || text(payload.note) || kindLabel;
  }
  return {
    kind: row.kind,
    kind_label: kindLabel,
    recorded_at: row.recorded_at,
    recorded_label: formatHospitalizationAdmittedAt(row.recorded_at),
    summary,
  };
}

function scheduleLabel(version: VersionRow): string | null {
  if (version.schedule_kind === 'interval' && version.interval_hours != null) {
    return `a cada ${version.interval_hours} h`;
  }
  const times = (version.times ?? []).filter(Boolean);
  return times.length ? times.join(', ') : null;
}

export async function resolveActiveHospitalization(
  ctx: ActionContext,
  input: { pet_name?: string; hospitalization_id?: string },
): Promise<{ ok: true; item: HospitalizationCensusItem } | { ok: false; result: ActionResult }> {
  if (input.hospitalization_id) {
    const census = await listActiveHospitalizationCensus(ctx);
    if (census.status !== 'executed') return { ok: false, result: census };
    const pets = (census.data?.pets ?? []) as HospitalizationCensusItem[];
    const item = pets.find((row) => row.hospitalization_id === input.hospitalization_id);
    if (!item) {
      return {
        ok: false,
        result: { status: 'not_found', message: 'Internação ativa não encontrada nesta unidade.' },
      };
    }
    if (input.pet_name && item.pet_name && input.pet_name.trim()) {
      const named = await listActiveHospitalizationCensus(ctx, input.pet_name);
      if (named.status === 'needs_disambiguation' || named.status === 'not_found') {
        return { ok: false, result: named };
      }
    }
    return { ok: true, item };
  }
  if (!input.pet_name?.trim()) {
    return {
      ok: false,
      result: { status: 'validation_error', message: 'Informe o nome do pet internado.' },
    };
  }
  const census = await listActiveHospitalizationCensus(ctx, input.pet_name);
  if (census.status !== 'executed') return { ok: false, result: census };
  const pets = (census.data?.pets ?? []) as HospitalizationCensusItem[];
  const item = pets[0];
  if (!item) {
    return {
      ok: false,
      result: {
        status: 'not_found',
        message: `Não encontrei ${input.pet_name} internado nesta unidade.`,
        petName: input.pet_name,
      },
    };
  }
  return { ok: true, item };
}

export async function loadHospitalizationChart(
  ctx: ActionContext,
  input: { pet_name?: string; hospitalization_id?: string },
): Promise<ActionResult> {
  const resolved = await resolveActiveHospitalization(ctx, input);
  if (!resolved.ok) return resolved.result;
  const item = resolved.item;

  const { data: hosp, error: hospErr } = await supabaseAdmin
    .from('hub_hospitalizations')
    .select('id, pet_id, unit_id, status, admitted_at, reason, admission_notes, hub_encounter_id, hub_case_id')
    .eq('id', item.hospitalization_id)
    .eq('clinic_id', ctx.clinicId)
    .eq('unit_id', ctx.unitId)
    .eq('status', 'active')
    .is('deleted_at', null)
    .maybeSingle();
  if (hospErr) {
    return { status: 'temporarily_unavailable', message: 'Não consegui abrir a ficha agora.' };
  }
  if (!hosp) {
    return { status: 'not_found', message: 'Internação ativa não encontrada nesta unidade.', petName: item.pet_name };
  }

  try {
    await reconcileHospitalizationMedDoses({
      clinicId: ctx.clinicId,
      hospitalizationId: item.hospitalization_id,
    });
  } catch (err) {
    console.error('loadHospitalizationChart reconcile', err);
  }

  const today = todayYmdSp();
  const [eventsRes, ordersRes, dosesRes] = await Promise.all([
    supabaseAdmin
      .from('hub_hospitalization_events')
      .select('id, kind, recorded_at, payload')
      .eq('hospitalization_id', item.hospitalization_id)
      .order('recorded_at', { ascending: false })
      .limit(12),
    supabaseAdmin
      .from('hub_hospitalization_med_orders')
      .select('id, status, current_version_id')
      .eq('hospitalization_id', item.hospitalization_id)
      .eq('clinic_id', ctx.clinicId)
      .order('sort_order', { ascending: true }),
    supabaseAdmin
      .from('hub_hospitalization_med_doses')
      .select('id, order_id, order_version_id, status, scheduled_for, task_date')
      .eq('hospitalization_id', item.hospitalization_id)
      .eq('clinic_id', ctx.clinicId)
      .eq('task_date', today)
      .order('scheduled_for', { ascending: true }),
  ]);

  if (eventsRes.error || ordersRes.error || dosesRes.error) {
    return { status: 'temporarily_unavailable', message: 'Não consegui ler a ficha agora.', petName: item.pet_name };
  }

  const orders = ((ordersRes.data ?? []) as OrderRow[]).filter(
    (order) => order.status === 'active' || order.status === 'suspended',
  );
  const versionIds = [
    ...new Set(
      [
        ...orders.map((order) => order.current_version_id).filter((id): id is string => Boolean(id)),
        ...((dosesRes.data ?? []) as DoseRow[]).map((dose) => dose.order_version_id),
      ].filter(Boolean),
    ),
  ];
  let versions: VersionRow[] = [];
  if (versionIds.length) {
    const versionsRes = await supabaseAdmin
      .from('hub_hospitalization_med_order_versions')
      .select(
        'id, order_id, medication_name, presentation, dose_value, dose_unit, route, schedule_kind, times, interval_hours, instructions',
      )
      .eq('clinic_id', ctx.clinicId)
      .in('id', versionIds);
    if (versionsRes.error) {
      return { status: 'temporarily_unavailable', message: 'Não consegui ler o plano de medicação agora.', petName: item.pet_name };
    }
    versions = (versionsRes.data ?? []) as VersionRow[];
  }
  const versionById = new Map(versions.map((version) => [version.id, version]));

  const events = ((eventsRes.data ?? []) as EventRow[]).map(summarizeHospitalizationEvent);
  const plan = orders.map((order) => {
    const version = order.current_version_id ? versionById.get(order.current_version_id) : undefined;
    return {
      order_id: order.id,
      status: order.status,
      status_label: ORDER_STATUS_LABEL[order.status] ?? order.status,
      medication_name: version?.medication_name ?? null,
      presentation: version?.presentation ?? null,
      dose_label:
        version?.dose_value != null && version.dose_unit
          ? formatDoseLabel(version.dose_value, version.dose_unit)
          : null,
      route: version?.route ?? null,
      schedule: version ? scheduleLabel(version) : null,
      instructions: version?.instructions ?? null,
    };
  });
  const now = new Date();
  const doses = ((dosesRes.data ?? []) as DoseRow[])
    .filter((dose) => dose.status !== 'cancelled')
    .map((dose) => {
      const version = versionById.get(dose.order_version_id);
      const overdue = isDoseOverdue(dose.status, dose.scheduled_for, now);
      return {
        dose_id: dose.id,
        medication_name: version?.medication_name ?? null,
        dose_label:
          version?.dose_value != null && version.dose_unit
            ? formatDoseLabel(version.dose_value, version.dose_unit)
            : null,
        route: version?.route ?? null,
        scheduled_for: dose.scheduled_for,
        time: hmInSp(new Date(dose.scheduled_for)),
        status: dose.status,
        status_label: overdue ? 'Atrasada' : DOSE_STATUS_LABEL[dose.status] ?? dose.status,
        overdue,
      };
    });

  const pending = doses.filter((dose) => dose.status === 'pending').length;
  const overdue = doses.filter((dose) => dose.overdue).length;
  const bed = item.without_bed ? 'sem leito' : `leito ${item.bed}`;
  const bits = [`${item.pet_name} internado, ${bed}`];
  if (item.reason) bits.push(item.reason);
  if (events[0]) bits.push(`último registro: ${events[0].kind_label.toLowerCase()} (${events[0].summary})`);
  if (plan.length) bits.push(`${plan.length} ${plan.length === 1 ? 'medicação no plano' : 'medicações no plano'}`);
  if (doses.length) {
    bits.push(
      overdue
        ? `${pending} dose${pending === 1 ? '' : 's'} pendente${pending === 1 ? '' : 's'}, ${overdue} atrasada${overdue === 1 ? '' : 's'}`
        : `${pending} dose${pending === 1 ? '' : 's'} pendente${pending === 1 ? '' : 's'} hoje`,
    );
  }

  return {
    status: 'executed',
    message: `${bits.join('. ')}.`,
    petName: item.pet_name,
    encounterId: (hosp as { hub_encounter_id?: string | null }).hub_encounter_id ?? undefined,
    data: {
      hospitalization_id: item.hospitalization_id,
      pet_name: item.pet_name,
      guardian_name: item.guardian_name,
      status: 'active',
      status_label: 'Internado',
      bed: item.bed,
      without_bed: item.without_bed,
      reason: item.reason,
      admission_notes: text((hosp as { admission_notes?: string | null }).admission_notes),
      admitted_at: item.admitted_at,
      admitted_label: item.admitted_label,
      encounter_id: (hosp as { hub_encounter_id?: string | null }).hub_encounter_id ?? null,
      case_id: (hosp as { hub_case_id?: string | null }).hub_case_id ?? null,
      events,
      medication_plan: plan,
      doses_today: doses,
      dose_date: today,
    },
  };
}
