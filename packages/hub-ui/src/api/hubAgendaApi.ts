import { apiRequest } from '@petimi/web-core';

const basePath = '/api/hub/appointments';

export type HubAppointmentStatus =
  | 'pending_confirm'
  | 'confirmed'
  | 'checked_in'
  | 'in_progress'
  | 'done'
  | 'cancelled'
  | 'paid'
  | 'no_show';

export type HubAppointmentKind =
  | 'standard'
  | 'hotel_stay'
  | 'daycare_block'
  | 'pickup_route'
  | 'clinical_walk_in'
  | 'clinical_emergency'
  | 'walk_in';

export type HubAppointmentServiceTypeRef = {
  name: string;
  code: string;
  service_group: string;
  agenda_color: string | null;
  group_color?: string | null;
  default_duration_minutes: number | null;
  is_addon?: boolean;
};

export type HubAppointmentStaffRef = {
  full_name: string;
  agenda_color: string | null;
};

export type HubAppointmentPetRef = {
  name: string;
  species?: string | null;
  breed?: string | null;
  size_tier?: string;
  coat_type?: string | null;
  birth_date?: string | null;
  behavior_tags?: string[] | null;
};
export type HubAppointmentGuardianRef = { full_name: string };
export type HubAppointmentUnitRef = { name: string };

export type HubAppointmentServiceLine = {
  id: string;
  hub_service_type_id: string;
  duration_minutes: number;
  order_index: number;
  pricing_porte_tier_applied?: string | null;
  pricing_coat_type_applied?: string | null;
  cost_amount_applied?: number | null;
  sale_amount_applied?: number | null;
  pricing_variant?: HubAppointmentPricingVariant | null;
  service_type: HubAppointmentServiceTypeRef | null;
};

export type HubAppointment = {
  id: string;
  clinic_id: string;
  unit_id: string | null;
  care_location_kind?: 'own_unit' | 'partner_clinic';
  hub_partner_clinic_id?: string | null;
  partner_clinic?: { id: string; name: string } | null;
  hub_service_type_id: string;
  hub_staff_member_id: string | null;
  pet_id: string | null;
  guardian_id: string | null;
  starts_at: string;
  ends_at: string;
  status: HubAppointmentStatus;
  resource_label: string | null;
  hub_resource_id?: string | null;
  resource_released_at?: string | null;
  notes: string | null;
  appointment_kind: HubAppointmentKind;
  title: string | null;
  description: string | null;
  financial_notes?: string | null;
  series_id: string | null;
  series_occurrence_date: string | null;
  parent_appointment_id?: string | null;
  created_at: string;
  updated_at: string;
  pricing_porte_tier?: string | null;
  pricing_coat_type?: string | null;
  service_type: HubAppointmentServiceTypeRef | null;
  staff_member: HubAppointmentStaffRef | null;
  pet: HubAppointmentPetRef | null;
  guardian: HubAppointmentGuardianRef | null;
  unit: HubAppointmentUnitRef | null;
  services: HubAppointmentServiceLine[];
  hub_encounter_id?: string | null;
  hub_encounter_status?: string | null;
  financial_adjustment_pending?: boolean;
  comanda_id?: string | null;
  visit_group_id?: string | null;
};

export type HubAgendaCalendarBlock = {
  id: string;
  clinic_id: string;
  block_date: string;
  label: string;
  kind: 'holiday' | 'closure' | 'reduced_staff' | 'other';
  created_at?: string;
  updated_at?: string;
};

export type ListHubAppointmentsParams = {
  clinic_id: string;
  from: string;
  to: string;
  unit_id?: string;
  care_location_kind?: 'own_unit' | 'partner_clinic';
  hub_staff_member_id?: string;
  hub_service_type_id?: string;
  service_group?: string;
  status?: HubAppointmentStatus;
  resource_label?: string;
};

export type HubSeriesEndingSoon = {
  series_id: string;
  remaining_count: number;
  last_starts_at: string;
  kind: 'daily' | 'weekly' | 'monthly' | string;
  interval_value: number;
  days_of_week: number[] | null;
  day_of_month: number | null;
  until_date: string | null;
  occurrences: number | null;
  sample_appointment_id: string;
  pet_id: string | null;
  guardian_id: string | null;
  title: string | null;
};

export type HubAppointmentRecurrenceRule = {
  /** Quinzenal viaja como 'weekly' com interval_value 2 (o backend também aceita 'biweekly'). */
  kind: 'daily' | 'weekly' | 'biweekly' | 'monthly';
  interval_value?: number;
  days_of_week?: number[] | null;
  day_of_month?: number | null;
  until_date?: string | null;
  occurrences?: number | null;
  billing_mode?: 'per_occurrence' | 'periodic_invoice';
  invoice_issue_rule?: 'fixed_day' | 'first_business_day' | null;
  invoice_issue_day?: number | null;
  invoice_due_rule?: 'same_day' | 'plus_days' | 'fixed_day' | null;
  invoice_due_day?: number | null;
  invoice_due_plus_days?: number | null;
  /** Desconto de cabeçalho (%) na fatura mensal (0–100). */
  invoice_discount_percent?: number | null;
};

export type HubAppointmentPricingVariant = {
  km_tier_index?: number;
  custom_tier_index?: number;
  period?: 'full_day' | 'half_day';
  consult_type?: 'padrao' | 'retorno';
};

export type HubAppointmentPickupRoutePricing = {
  hub_service_type_id: string;
  pricing_variant: { km_tier_index?: number; custom_tier_index?: number };
};

export type CreatePickupRouteBlock = {
  starts_at: string;
  ends_at: string;
  resource_label?: string | null;
  hub_staff_member_id?: string | null;
};

export type CreateExtraBlock = {
  id?: string;
  starts_at: string;
  ends_at: string;
  services: Array<{
    hub_service_type_id: string;
    duration_minutes: number;
    pricing_porte_tier?: string | null;
    pricing_coat_type?: string | null;
    pricing_variant?: HubAppointmentPricingVariant | null;
  }>;
  hub_staff_member_id?: string | null;
  resource_label?: string | null;
  hub_resource_id?: string | null;
  status?: HubAppointmentStatus;
  notes?: string | null;
  title?: string | null;
  /** Recorrência própria deste bloco (não herda a série do pai). */
  recurrence?: HubAppointmentRecurrenceRule | null;
  with_pickup_route_before?: CreatePickupRouteBlock | null;
  with_pickup_route_after?: CreatePickupRouteBlock | null;
  pickup_route_pricing?: HubAppointmentPickupRoutePricing | null;
};

export type CreateHubAppointmentPayload = {
  clinic_id: string;
  unit_id?: string | null;
  hub_service_type_id: string;
  hub_staff_member_id?: string | null;
  pet_id?: string | null;
  guardian_id?: string | null;
  starts_at: string;
  ends_at: string;
  status?: HubAppointmentStatus;
  resource_label?: string | null;
  hub_resource_id?: string | null;
  notes?: string | null;
  appointment_kind?: HubAppointmentKind;
  title?: string | null;
  description?: string | null;
  financial_notes?: string | null;
  services?: Array<{
    hub_service_type_id: string;
    duration_minutes: number;
    pricing_porte_tier?: string | null;
    pricing_coat_type?: string | null;
    pricing_variant?: HubAppointmentPricingVariant | null;
    sale_amount_override?: number | null;
    persist_special_price?: boolean;
    persist_special_scope?: 'pet' | 'guardian';
  }>;
  pricing_porte_tier?: string | null;
  pricing_coat_type?: string | null;
  with_pickup_route_before?: CreatePickupRouteBlock | null;
  with_pickup_route_after?: CreatePickupRouteBlock | null;
  pickup_route_pricing?: HubAppointmentPickupRoutePricing | null;
  /** L&T como serviço principal: modo operacional (1 ou 2 paradas). */
  standalone_pickup_mode?: 'round_trip' | 'pickup_only' | 'delivery_only';
  /** Retorno quando standalone_pickup_mode = round_trip. */
  standalone_pickup_return?: CreatePickupRouteBlock | null;
  extra_blocks?: CreateExtraBlock[];
  /**
   * Quando true, extras não entram na série do pai: cada um tem recorrência/L&T próprios
   * (ou ocorrência única). Default no cliente após Fase 1.
   */
  independent_extra_blocks?: boolean;
  /** Cria reserva boarding `reserved` ao salvar hotel/creche. */
  create_boarding_reservation?: boolean;
  recurrence?: HubAppointmentRecurrenceRule | null;
  intake_hub_case_id?: string | null;
  intake_create_new_case?: boolean;
  intake_new_case_title?: string | null;
  /** Permite sobrepor outro slot após confirmação explícita do usuário. */
  allow_schedule_overlap?: boolean;
  visit_group_id?: string | null;
  care_location_kind?: 'own_unit' | 'partner_clinic';
  hub_partner_clinic_id?: string | null;
};

export type CreateHubAppointmentBatchPetEntry = {
  pet_id: string;
  pricing_porte_tier?: string | null;
  pricing_coat_type?: string | null;
  services?: CreateHubAppointmentPayload['services'];
  starts_at?: string;
  ends_at?: string;
  hub_staff_member_id?: string | null;
  resource_label?: string | null;
  hub_resource_id?: string | null;
  extra_blocks?: CreateExtraBlock[];
};

export type CreateHubAppointmentBatchPayload = {
  clinic_id: string;
  visit_group_id?: string | null;
  shared: CreateHubAppointmentPayload;
  pets: CreateHubAppointmentBatchPetEntry[];
};

export type PatchHubAppointmentPayload = {
  clinic_id: string;
  unit_id?: string | null;
  hub_service_type_id?: string;
  hub_staff_member_id?: string | null;
  pet_id?: string | null;
  guardian_id?: string | null;
  starts_at?: string;
  ends_at?: string;
  status?: HubAppointmentStatus;
  resource_label?: string | null;
  hub_resource_id?: string | null;
  notes?: string | null;
  financial_notes?: string | null;
  appointment_kind?: HubAppointmentKind;
  deleted?: boolean;
  title?: string | null;
  description?: string | null;
  services?: Array<{
    hub_service_type_id: string;
    duration_minutes: number;
    pricing_porte_tier?: string | null;
    pricing_coat_type?: string | null;
    pricing_variant?: HubAppointmentPricingVariant | null;
  }>;
  pricing_porte_tier?: string | null;
  pricing_coat_type?: string | null;
  intake_hub_case_id?: string | null;
  intake_create_new_case?: boolean;
  intake_new_case_title?: string | null;
  extra_blocks?: CreateExtraBlock[];
  /** Permite sobrepor outro slot após confirmação explícita do usuário. */
  allow_schedule_overlap?: boolean;
  /** Confirma segundo encaixe clínico do mesmo pet com atendimento/encaixe em aberto. */
  allow_duplicate_open?: boolean;
};

function listAppointmentsUrl(p: ListHubAppointmentsParams): string {
  const q = new URLSearchParams({
    clinic_id: p.clinic_id,
    from: p.from,
    to: p.to,
  });
  if (p.unit_id) q.set('unit_id', p.unit_id);
  if (p.care_location_kind) q.set('care_location_kind', p.care_location_kind);
  if (p.hub_staff_member_id) q.set('hub_staff_member_id', p.hub_staff_member_id);
  if (p.hub_service_type_id) q.set('hub_service_type_id', p.hub_service_type_id);
  if (p.service_group) q.set('service_group', p.service_group);
  if (p.status) q.set('status', p.status);
  if (p.resource_label) q.set('resource_label', p.resource_label);
  return `${basePath}?${q.toString()}`;
}

function calendarBlocksUrl(clinicId: string, from: string, to: string): string {
  const q = new URLSearchParams({ clinic_id: clinicId, from, to });
  return `${basePath}/calendar-blocks?${q.toString()}`;
}

export const hubAgendaApi = {
  async listSeriesEndingSoon(p: {
    clinic_id: string;
    max_remaining?: number;
    within_days?: number;
  }): Promise<{ series: HubSeriesEndingSoon[] }> {
    const q = new URLSearchParams({ clinic_id: p.clinic_id });
    if (p.max_remaining != null) q.set('max_remaining', String(p.max_remaining));
    if (p.within_days != null) q.set('within_days', String(p.within_days));
    return apiRequest(`${basePath}/series-ending-soon?${q.toString()}`) as Promise<{
      series: HubSeriesEndingSoon[];
    }>;
  },

  async list(p: ListHubAppointmentsParams): Promise<{ appointments: HubAppointment[]; range: { from: string; to: string } }> {
    return apiRequest(listAppointmentsUrl(p)) as Promise<{
      appointments: HubAppointment[];
      range: { from: string; to: string };
    }>;
  },

  async listCalendarBlocks(
    clinicId: string,
    fromYmd: string,
    toYmd: string,
  ): Promise<{ blocks: HubAgendaCalendarBlock[] }> {
    return apiRequest(calendarBlocksUrl(clinicId, fromYmd, toYmd)) as Promise<{ blocks: HubAgendaCalendarBlock[] }>;
  },

  async create(payload: CreateHubAppointmentPayload): Promise<{
    appointment: HubAppointment;
    created_count: number;
    conflict_count: number;
    conflicts?: Array<{ date: string; reason: string; conflictingId?: string }>;
  }> {
    return apiRequest(basePath, {
      method: 'POST',
      body: JSON.stringify(payload),
    }) as Promise<{
      appointment: HubAppointment;
      created_count: number;
      conflict_count: number;
      conflicts?: Array<{ date: string; reason: string; conflictingId?: string }>;
    }>;
  },

  async createBatch(payload: CreateHubAppointmentBatchPayload): Promise<{
    visit_group_id: string;
    appointments: HubAppointment[];
    created_count: number;
  }> {
    return apiRequest(`${basePath}/batch`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }) as Promise<{
      visit_group_id: string;
      appointments: HubAppointment[];
      created_count: number;
    }>;
  },

  async patch(
    id: string,
    payload: PatchHubAppointmentPayload,
    opts?: { scope?: 'this' | 'future' | 'all' },
  ): Promise<{
    appointment: HubAppointment;
    updated_count: number;
    comanda_effects?: {
      cancelled_ids: string[];
      pending_adjustment_ids: string[];
    };
  }> {
    const scope = opts?.scope ?? 'this';
    return apiRequest(`${basePath}/${encodeURIComponent(id)}?scope=${scope}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }) as Promise<{
      appointment: HubAppointment;
      updated_count: number;
      comanda_effects?: {
        cancelled_ids: string[];
        pending_adjustment_ids: string[];
      };
    }>;
  },

  async concludeForCaixa(
    id: string,
    clinicId: string,
  ): Promise<{
    appointment: HubAppointment;
    final_status: string;
    steps_applied: HubAppointmentStatus[];
  }> {
    return apiRequest(`${basePath}/${encodeURIComponent(id)}/caixa-conclude`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId }),
    }) as Promise<{
      appointment: HubAppointment;
      final_status: string;
      steps_applied: HubAppointmentStatus[];
    }>;
  },

  async upsertCalendarBlock(payload: {
    clinic_id: string;
    block_date: string;
    label: string;
    kind?: 'holiday' | 'closure' | 'reduced_staff' | 'other';
  }): Promise<{ block: HubAgendaCalendarBlock }> {
    return apiRequest(`${basePath}/calendar-blocks`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }) as Promise<{ block: HubAgendaCalendarBlock }>;
  },

  async deleteCalendarBlock(id: string, clinicId: string): Promise<void> {
    await apiRequest(`${basePath}/calendar-blocks/${encodeURIComponent(id)}?clinic_id=${encodeURIComponent(clinicId)}`, {
      method: 'DELETE',
    });
  },
};
