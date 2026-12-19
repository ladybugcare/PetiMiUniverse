/**
 * Apuração imutável de comissão por linha de recebível.
 * Resolve profissional (matriz de origem), casa regra ativa no instante e congela valor.
 * Não recalcula finanças — usa base líquida de hubReceivableFinancialBalance.
 */

import { supabaseAdmin } from '../../config/supabase';
import { resolveStaffIdForUser } from './hubStaffResolve';
import {
  allocateLiquidLineAmounts,
  commissionAdjustmentForReturn,
} from './hubReceivableFinancialBalance';
import {
  computeCommissionAmount,
  matchRuleForLine,
  rulesHaveServiceGroup,
  type CommissionRuleBasis,
  type CommissionRuleRow,
} from './hubCommissionCalc';

export type CommissionStaffSource = 'service_executor' | 'sale_author' | 'none' | 'planned_driver';

export type { CommissionRuleBasis, CommissionRuleRow };
export {
  computeCommissionAmount,
  matchRuleForLine,
  rulesHaveServiceGroup,
  CommissionGroupMapRequiredError,
  isHubCommissionServiceGroup,
  HUB_COMMISSION_SERVICE_GROUPS,
} from './hubCommissionCalc';

export type CommissionSnapshotFields = {
  commission_staff_member_id: string | null;
  commission_staff_source: CommissionStaffSource;
  commission_attributed_at: string;
  commission_rule_id: string | null;
  commission_rule_basis: CommissionRuleBasis | null;
  commission_rule_rate: number | null;
  commission_basis_amount: number;
  commission_original_amount: number;
  commission_accrued_at: string;
};

export type AccrualLineInput = {
  /** Identificador estável só para mapear líquidos (ex.: comanda_item_id). */
  key: string;
  line_total: number;
  /** Quantidade da linha — usada em fixed_per_unit. */
  quantity?: number | null;
  hub_service_type_id: string | null;
  hub_inventory_item_id: string | null;
  item_kind: string | null;
  origin_type: string | null;
  origin_id: string | null;
  /** Vendedor já persistido na comanda (produtos). */
  sold_by_staff_id: string | null;
  /** source_line_id / appointment_service id etc. quando sem comanda. */
  source_line_id?: string | null;
};

export type AccrueCommissionsOpts = {
  clinicId: string;
  lines: AccrualLineInput[];
  originalAmount: number;
  netAmountAtSale: number;
  /**
   * Usuário autenticado da operação que **cria** a linha financeira.
   * Só vira sale_author se o produto ainda não tem sold_by e a política
   * allowActingUserAsSaleAuthor=true (ex.: produto avulso / venda rápida).
   */
  actingUserId?: string | null;
  /** Se true, resolve staff do actingUser para produtos sem sold_by. Default false no handoff/auto-close. */
  allowActingUserAsSaleAuthor?: boolean;
  /** Instantâneo ISO; default now. */
  accruedAt?: string;
  /** Regras pré-carregadas (evita N+1). Se omitido, carrega da clínica. */
  rules?: CommissionRuleRow[];
  /** Mapa tipo→grupo; se omitido e houver regras de grupo, carrega da clínica. */
  groupByTypeId?: Map<string, string> | null;
};

export type ServiceExecutorResolution = {
  staffId: string | null;
  /** service_executor = definitivo; planned_driver = L&T provisório; null = sem staff. */
  source: 'service_executor' | 'planned_driver' | null;
};

export async function loadActiveCommissionRules(clinicId: string): Promise<CommissionRuleRow[]> {
  const { data, error } = await supabaseAdmin
    .from('hub_commission_rules')
    .select('id, hub_service_type_id, hub_inventory_item_id, service_group, basis, rate')
    .eq('clinic_id', clinicId)
    .eq('active', true)
    .is('deleted_at', null);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({
    id: r.id as string,
    hub_service_type_id: (r.hub_service_type_id as string | null) ?? null,
    hub_inventory_item_id: (r.hub_inventory_item_id as string | null) ?? null,
    service_group: (r.service_group as string | null) ?? null,
    basis: r.basis as CommissionRuleBasis,
    rate: Number(r.rate ?? 0),
  }));
}

/** Carrega mapa hub_service_type_id → service_group para a clínica (multi-tenant). */
export async function loadServiceGroupByTypeId(
  clinicId: string,
  typeIds: Array<string | null | undefined>,
): Promise<Map<string, string>> {
  const ids = [...new Set(typeIds.filter((id): id is string => Boolean(id)))];
  const map = new Map<string, string>();
  if (ids.length === 0) return map;
  const { data, error } = await supabaseAdmin
    .from('hub_service_types')
    .select('id, service_group')
    .eq('clinic_id', clinicId)
    .in('id', ids);
  if (error) throw new Error(error.message);
  for (const row of data ?? []) {
    const id = row.id as string;
    const g = (row.service_group as string | null) ?? null;
    if (g) map.set(id, g);
  }
  return map;
}

async function assertStaffInClinic(clinicId: string, staffId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from('hub_staff_members')
    .select('id')
    .eq('id', staffId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  return Boolean(data?.id);
}

/** Resolve executor de serviço conforme matriz do plano (sem inferências proibidas). */
export async function resolveServiceExecutorStaff(opts: {
  clinicId: string;
  originType: string | null;
  originId: string | null;
}): Promise<ServiceExecutorResolution> {
  const { clinicId, originType, originId } = opts;
  if (!originType || !originId) return { staffId: null, source: null };

  if (originType === 'appointment_service') {
    const { data: svc } = await supabaseAdmin
      .from('hub_appointment_services')
      .select('id, executed_by_staff_id, appointment_id')
      .eq('id', originId)
      .maybeSingle();
    if (!svc) return { staffId: null, source: null };
    if (svc.executed_by_staff_id) {
      const ok = await assertStaffInClinic(clinicId, svc.executed_by_staff_id as string);
      return ok
        ? { staffId: svc.executed_by_staff_id as string, source: 'service_executor' }
        : { staffId: null, source: null };
    }
    // L&T: rota definitiva → previsto no agendamento
    const appointmentId = svc.appointment_id as string | null;
    if (!appointmentId) return { staffId: null, source: null };
    const { data: appt } = await supabaseAdmin
      .from('hub_appointments')
      .select('id, appointment_kind, hub_staff_member_id')
      .eq('id', appointmentId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    const apptKind = String(appt?.appointment_kind ?? '');
    const plannedStaffId = (appt?.hub_staff_member_id as string | null) ?? null;
    if (apptKind !== 'pickup_route') {
      return { staffId: null, source: null };
    }
    const { data: stop } = await supabaseAdmin
      .from('hub_pickup_stops')
      .select('hub_pickup_route_id')
      .eq('hub_appointment_id', appointmentId)
      .maybeSingle();
    const routeId = (stop?.hub_pickup_route_id as string | null) ?? null;
    if (routeId) {
      const { data: route } = await supabaseAdmin
        .from('hub_pickup_routes')
        .select('driver_staff_id')
        .eq('id', routeId)
        .eq('clinic_id', clinicId)
        .maybeSingle();
      const routeDriverId = (route?.driver_staff_id as string | null) ?? null;
      if (routeDriverId && (await assertStaffInClinic(clinicId, routeDriverId))) {
        return { staffId: routeDriverId, source: 'service_executor' };
      }
    }
    if (plannedStaffId && (await assertStaffInClinic(clinicId, plannedStaffId))) {
      return { staffId: plannedStaffId, source: 'planned_driver' };
    }
    return { staffId: null, source: null };
  }

  if (originType === 'grooming_extra') {
    // created_by_staff_id = cadastro, não executor — usar tosador da sessão
    const { data: extra } = await supabaseAdmin
      .from('hub_grooming_session_extras')
      .select('id, hub_grooming_session_id, clinic_id')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    if (!extra?.hub_grooming_session_id) return { staffId: null, source: null };
    const { data: session } = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select('id, hub_staff_member_id, clinic_id')
      .eq('id', extra.hub_grooming_session_id as string)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    const sid = (session?.hub_staff_member_id as string | null) ?? null;
    if (!sid) return { staffId: null, source: null };
    return (await assertStaffInClinic(clinicId, sid))
      ? { staffId: sid, source: 'service_executor' }
      : { staffId: null, source: null };
  }

  if (originType === 'vaccination') {
    const { data } = await supabaseAdmin
      .from('hub_vaccination_records')
      .select('hub_staff_member_id')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    const sid = (data?.hub_staff_member_id as string | null) ?? null;
    if (!sid) return { staffId: null, source: null };
    return (await assertStaffInClinic(clinicId, sid))
      ? { staffId: sid, source: 'service_executor' }
      : { staffId: null, source: null };
  }

  if (originType === 'medication_service') {
    const { data } = await supabaseAdmin
      .from('hub_encounter_medication_administrations')
      .select('hub_staff_member_id')
      .eq('id', originId)
      .maybeSingle();
    const sid = (data?.hub_staff_member_id as string | null) ?? null;
    if (!sid) return { staffId: null, source: null };
    return (await assertStaffInClinic(clinicId, sid))
      ? { staffId: sid, source: 'service_executor' }
      : { staffId: null, source: null };
  }

  if (originType === 'clinical_exam') {
    // requested_by = solicitante — proibido; Sem profissional
    return { staffId: null, source: null };
  }

  if (originType === 'surgery_service') {
    const { data: ss } = await supabaseAdmin
      .from('hub_surgery_services')
      .select('surgery_id')
      .eq('id', originId)
      .maybeSingle();
    if (!ss?.surgery_id) return { staffId: null, source: null };
    const { data: surg } = await supabaseAdmin
      .from('hub_surgeries')
      .select('hub_staff_member_id')
      .eq('id', ss.surgery_id as string)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    const sid = (surg?.hub_staff_member_id as string | null) ?? null;
    if (!sid) return { staffId: null, source: null };
    return (await assertStaffInClinic(clinicId, sid))
      ? { staffId: sid, source: 'service_executor' }
      : { staffId: null, source: null };
  }

  if (originType === 'encounter_service') {
    const { data: es } = await supabaseAdmin
      .from('hub_encounter_services')
      .select('hub_encounter_id')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    if (!es?.hub_encounter_id) return { staffId: null, source: null };
    const { data: enc } = await supabaseAdmin
      .from('hub_encounters')
      .select('hub_staff_member_id')
      .eq('id', es.hub_encounter_id as string)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    const sid = (enc?.hub_staff_member_id as string | null) ?? null;
    if (!sid) return { staffId: null, source: null };
    return (await assertStaffInClinic(clinicId, sid))
      ? { staffId: sid, source: 'service_executor' }
      : { staffId: null, source: null };
  }

  if (originType === 'hospitalization_daily') {
    return { staffId: null, source: null };
  }

  if (originType === 'hospitalization_charge') {
    // Só atribuir se houver dose 1:1 determinística (hospitalization_charge_id UNIQUE)
    const { data: dose } = await supabaseAdmin
      .from('hub_hospitalization_med_doses')
      .select('id, administered_by_staff_id')
      .eq('hospitalization_charge_id', originId)
      .maybeSingle();
    const sid = (dose?.administered_by_staff_id as string | null) ?? null;
    if (!sid) return { staffId: null, source: null };
    return (await assertStaffInClinic(clinicId, sid))
      ? { staffId: sid, source: 'service_executor' }
      : { staffId: null, source: null };
  }

  // boarding_*, quote_line, package_purchase, manual_line, etc.
  return { staffId: null, source: null };
}

export async function resolveLineStaff(opts: {
  clinicId: string;
  line: AccrualLineInput;
  actingUserId?: string | null;
  allowActingUserAsSaleAuthor?: boolean;
}): Promise<{ staffId: string | null; source: CommissionStaffSource }> {
  const { clinicId, line, actingUserId, allowActingUserAsSaleAuthor } = opts;
  const isProduct =
    String(line.item_kind ?? '') === 'product' || Boolean(line.hub_inventory_item_id && !line.hub_service_type_id);

  if (isProduct) {
    if (line.sold_by_staff_id) {
      const ok = await assertStaffInClinic(clinicId, line.sold_by_staff_id);
      if (ok) return { staffId: line.sold_by_staff_id, source: 'sale_author' };
    }
    if (allowActingUserAsSaleAuthor && actingUserId) {
      const sid = await resolveStaffIdForUser(clinicId, actingUserId);
      if (sid && (await assertStaffInClinic(clinicId, sid))) {
        return { staffId: sid, source: 'sale_author' };
      }
    }
    return { staffId: null, source: 'none' };
  }

  // Serviço
  const originId = line.origin_id ?? line.source_line_id ?? null;
  const resolved = await resolveServiceExecutorStaff({
    clinicId,
    originType: line.origin_type,
    originId,
  });
  if (resolved.staffId && resolved.source) {
    return { staffId: resolved.staffId, source: resolved.source };
  }
  return { staffId: null, source: 'none' };
}

/**
 * Calcula snapshots para um grupo de linhas do mesmo recebível
 * (mesmo original_amount / net_amount_at_sale).
 */
export async function accrueCommissionSnapshots(
  opts: AccrueCommissionsOpts,
): Promise<Map<string, CommissionSnapshotFields>> {
  const accruedAt = opts.accruedAt ?? new Date().toISOString();
  const rules = opts.rules ?? (await loadActiveCommissionRules(opts.clinicId));
  let groupByTypeId = opts.groupByTypeId ?? null;
  if (rulesHaveServiceGroup(rules) && !groupByTypeId) {
    groupByTypeId = await loadServiceGroupByTypeId(
      opts.clinicId,
      opts.lines.map((l) => l.hub_service_type_id),
    );
  }

  const liquids = allocateLiquidLineAmounts({
    lineTotals: opts.lines.map((l) => Number(l.line_total ?? 0)),
    originalAmount: opts.originalAmount,
    netAmountAtSale: opts.netAmountAtSale,
  });

  const staffByLine = await Promise.all(
    opts.lines.map((line) =>
      resolveLineStaff({
        clinicId: opts.clinicId,
        line,
        actingUserId: opts.actingUserId,
        allowActingUserAsSaleAuthor: opts.allowActingUserAsSaleAuthor ?? false,
      }),
    ),
  );

  const out = new Map<string, CommissionSnapshotFields>();
  for (let i = 0; i < opts.lines.length; i++) {
    const line = opts.lines[i]!;
    const liquidBase = liquids[i] ?? 0;
    const staff = staffByLine[i]!;
    const rule = matchRuleForLine(rules, line, groupByTypeId);
    const commission = computeCommissionAmount(
      rule,
      liquidBase,
      line.quantity == null ? undefined : Number(line.quantity),
    );

    out.set(line.key, {
      commission_staff_member_id: staff.staffId,
      commission_staff_source: staff.source,
      commission_attributed_at: accruedAt,
      commission_rule_id: rule?.id ?? null,
      commission_rule_basis: rule?.basis ?? null,
      commission_rule_rate: rule != null ? Number(rule.rate) : null,
      commission_basis_amount: liquidBase,
      commission_original_amount: commission,
      commission_accrued_at: accruedAt,
    });
  }
  return out;
}

/** Campos a mesclar no INSERT de hub_receivable_lines. */
export function snapshotToInsertFields(
  snap: CommissionSnapshotFields | undefined,
): Partial<CommissionSnapshotFields> {
  if (!snap) return {};
  return { ...snap };
}

/** Converte itens de comanda (ou equivalentes) em inputs de apuração. */
export function comandaItemsToAccrualInputs(
  items: Array<Record<string, unknown>>,
): AccrualLineInput[] {
  return items.map((it, idx) => ({
    key: String(it.id ?? `idx-${idx}`),
    line_total: Number(it.line_total ?? 0),
    quantity: Number(it.quantity ?? 1) || 1,
    hub_service_type_id: (it.hub_service_type_id as string | null) ?? null,
    hub_inventory_item_id: (it.hub_inventory_item_id as string | null) ?? null,
    item_kind: (it.item_kind as string | null) ?? null,
    origin_type: (it.origin_type as string | null) ?? null,
    origin_id: (it.origin_id as string | null) ?? null,
    sold_by_staff_id: (it.sold_by_staff_id as string | null) ?? null,
    source_line_id: (it.origin_id as string | null) ?? null,
  }));
}

/**
 * Apura snapshots para um grupo de itens e devolve Map key → campos de insert.
 * Falhas de regra/staff não interrompem o checkout — linha fica Sem profissional / sem regra.
 */
export async function buildCommissionInsertFieldsForItems(opts: {
  clinicId: string;
  items: Array<Record<string, unknown>>;
  originalAmount: number;
  netAmountAtSale: number;
  actingUserId?: string | null;
  allowActingUserAsSaleAuthor?: boolean;
}): Promise<Map<string, CommissionSnapshotFields>> {
  const inputs = comandaItemsToAccrualInputs(opts.items);
  return accrueCommissionSnapshots({
    clinicId: opts.clinicId,
    lines: inputs,
    originalAmount: opts.originalAmount,
    netAmountAtSale: opts.netAmountAtSale,
    actingUserId: opts.actingUserId,
    allowActingUserAsSaleAuthor: opts.allowActingUserAsSaleAuthor,
  });
}

export type MissingServiceExecutor = {
  origin_id: string;
  description?: string | null;
};

/**
 * Garante que linhas `appointment_service` com regra de comissão ativa
 * (e que não são pernas de L&T) tenham `executed_by_staff_id` antes da cobrança.
 * Sem regra que case o serviço → não bloqueia (apuração já tolera comissão 0).
 */
export async function assertServiceLinesHaveExecutor(
  clinicId: string,
  items: Array<{
    origin_type?: string | null;
    origin_id?: string | null;
    source_line_id?: string | null;
    line_kind?: string | null;
    description?: string | null;
  }>,
): Promise<{ ok: true } | { ok: false; missing: MissingServiceExecutor[]; message: string }> {
  const serviceIds = [
    ...new Set(
      items
        .filter((it) => {
          const originType = String(it.origin_type ?? '');
          const lineKind = String(it.line_kind ?? '');
          const isApptSvc =
            originType === 'appointment_service' || lineKind === 'appointment_service';
          const id = it.origin_id ?? it.source_line_id ?? null;
          return isApptSvc && Boolean(id);
        })
        .map((it) => String(it.origin_id ?? it.source_line_id)),
    ),
  ];
  if (serviceIds.length === 0) return { ok: true };

  const [rules, svcRes] = await Promise.all([
    loadActiveCommissionRules(clinicId),
    supabaseAdmin
      .from('hub_appointment_services')
      .select('id, executed_by_staff_id, appointment_id, hub_service_type_id')
      .in('id', serviceIds),
  ]);
  const hasServiceOrGroupRules = rules.some(
    (r) => Boolean(r.hub_service_type_id) || Boolean(r.service_group),
  );
  if (!hasServiceOrGroupRules) return { ok: true };

  const { data: svcRows, error: svcErr } = svcRes;
  if (svcErr) throw new Error(svcErr.message);

  const byId = new Map(
    (svcRows ?? []).map((r) => [
      r.id as string,
      {
        executed_by_staff_id: (r.executed_by_staff_id as string | null) ?? null,
        appointment_id: (r.appointment_id as string | null) ?? null,
        hub_service_type_id: (r.hub_service_type_id as string | null) ?? null,
      },
    ]),
  );

  const appointmentIds = [
    ...new Set(
      [...byId.values()]
        .map((r) => r.appointment_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const [groupByTypeId, apptRes] = await Promise.all([
    rulesHaveServiceGroup(rules)
      ? loadServiceGroupByTypeId(
          clinicId,
          [...byId.values()].map((r) => r.hub_service_type_id),
        )
      : Promise.resolve(null),
    appointmentIds.length > 0
      ? supabaseAdmin
          .from('hub_appointments')
          .select('id, appointment_kind')
          .eq('clinic_id', clinicId)
          .in('id', appointmentIds)
      : Promise.resolve({ data: [] as Array<{ id?: string; appointment_kind?: string | null }>, error: null }),
  ]);
  const kindByAppt = new Map<string, string>();
  if (apptRes.error) throw new Error(apptRes.error.message);
  for (const a of apptRes.data ?? []) {
    kindByAppt.set(a.id as string, String(a.appointment_kind ?? ''));
  }

  const descByOrigin = new Map<string, string | null>();
  for (const it of items) {
    const id = String(it.origin_id ?? it.source_line_id ?? '');
    if (id) descByOrigin.set(id, (it.description as string | null) ?? null);
  }

  const missing: MissingServiceExecutor[] = [];
  for (const sid of serviceIds) {
    const row = byId.get(sid);
    if (!row?.appointment_id) continue;
    if (kindByAppt.get(row.appointment_id) === 'pickup_route') continue;
    if (row.executed_by_staff_id) continue;
    const rule = matchRuleForLine(
      rules,
      {
        hub_service_type_id: row.hub_service_type_id,
        hub_inventory_item_id: null,
        item_kind: 'service',
      },
      groupByTypeId,
    );
    if (!rule) continue;
    missing.push({ origin_id: sid, description: descByOrigin.get(sid) ?? null });
  }

  if (missing.length === 0) return { ok: true };
  return {
    ok: false,
    missing,
    message: 'Marque a execução do serviço antes de faturar ou enviar ao financeiro.',
  };
}

/**
 * Preenche / promove staff de L&T já cobrado quando a rota tem motorista.
 * Atualiza linhas com staff null/none ou source planned_driver.
 * Não altera valor/regra congelados nem staff definitivo (service_executor / sale_author).
 */
export async function backfillPickupLegCommissionStaff(
  clinicId: string,
  routeId: string,
): Promise<{ updated: number }> {
  const { data: route, error: routeErr } = await supabaseAdmin
    .from('hub_pickup_routes')
    .select('id, driver_staff_id')
    .eq('id', routeId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  if (routeErr) throw new Error(routeErr.message);
  const driverId = (route?.driver_staff_id as string | null) ?? null;
  if (!driverId) return { updated: 0 };
  if (!(await assertStaffInClinic(clinicId, driverId))) return { updated: 0 };

  const { data: stops, error: stopsErr } = await supabaseAdmin
    .from('hub_pickup_stops')
    .select('hub_appointment_id')
    .eq('hub_pickup_route_id', routeId);
  if (stopsErr) throw new Error(stopsErr.message);
  const appointmentIds = [
    ...new Set(
      (stops ?? [])
        .map((s) => s.hub_appointment_id as string | null)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (appointmentIds.length === 0) return { updated: 0 };

  const { data: svcRows, error: svcErr } = await supabaseAdmin
    .from('hub_appointment_services')
    .select('id')
    .in('appointment_id', appointmentIds);
  if (svcErr) throw new Error(svcErr.message);
  const serviceIds = (svcRows ?? []).map((r) => r.id as string);
  if (serviceIds.length === 0) return { updated: 0 };

  const { data: candidates, error: candErr } = await supabaseAdmin
    .from('hub_receivable_lines')
    .select('id, commission_staff_member_id, commission_staff_source')
    .eq('clinic_id', clinicId)
    .in('source_line_id', serviceIds);
  if (candErr) throw new Error(candErr.message);

  const idsToUpdate = (candidates ?? [])
    .filter((row) => {
      const source = String(row.commission_staff_source ?? '');
      const staff = row.commission_staff_member_id as string | null;
      if (!staff) return true;
      return source === 'planned_driver' || source === 'none';
    })
    .map((row) => row.id as string);

  if (idsToUpdate.length === 0) return { updated: 0 };

  const now = new Date().toISOString();
  const { data: updatedRows, error: updErr } = await supabaseAdmin
    .from('hub_receivable_lines')
    .update({
      commission_staff_member_id: driverId,
      commission_staff_source: 'service_executor',
      commission_attributed_at: now,
    })
    .eq('clinic_id', clinicId)
    .in('id', idsToUpdate)
    .select('id');
  if (updErr) throw new Error(updErr.message);
  return { updated: (updatedRows ?? []).length };
}

/**
 * Preenche `commission_staff_member_id` em linhas de serviço já cobradas sem executor
 * (cobrança feita antes de marcar a execução). Não altera valor/regra congelados nem staff existente.
 */
export async function backfillServiceExecutorCommissionStaff(
  clinicId: string,
  serviceLineIds: string[],
  staffId: string | null | undefined,
): Promise<{ updated: number }> {
  const ids = [...new Set(serviceLineIds.filter(Boolean))];
  if (!staffId || ids.length === 0) return { updated: 0 };
  if (!(await assertStaffInClinic(clinicId, staffId))) return { updated: 0 };

  const now = new Date().toISOString();
  const { data: updatedRows, error: updErr } = await supabaseAdmin
    .from('hub_receivable_lines')
    .update({
      commission_staff_member_id: staffId,
      commission_staff_source: 'service_executor',
      commission_attributed_at: now,
    })
    .eq('clinic_id', clinicId)
    .in('source_line_id', ids)
    .is('commission_staff_member_id', null)
    .select('id');
  if (updErr) throw new Error(updErr.message);
  return { updated: (updatedRows ?? []).length };
}

export { commissionAdjustmentForReturn };
