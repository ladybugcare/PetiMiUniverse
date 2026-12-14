import { apiRequest } from '@petimi/web-core';
import type { HubServicePricingMatrix } from '../utils/hubServiceTypesPricingMatrix';

const basePath = '/api/hub/service-types';

export interface HubServiceType {
  id: string;
  clinic_id: string;
  code: string;
  name: string;
  service_group: string;
  /** Presente após migration `005_alter_hub_service_types_pricing.sql`. */
  cost_amount?: number;
  sale_amount?: number;
  /** Matriz opcional (`006_alter_hub_service_types_pricing_matrix.sql`). */
  pricing_matrix?: HubServicePricingMatrix | null;
  /**
   * Leva e Traz: o valor cadastrado é ida+volta (`round_trip`) ou por perna (`per_leg`).
   * Default: `round_trip`.
   */
  pickup_price_scope?: 'round_trip' | 'per_leg';
  default_duration_minutes: number | null;
  active: boolean;
  allow_scheduling?: boolean;
  agenda_color: string | null;
  /** Cor definida em Configurações → Grupos (`hub_service_groups`), quando existir linha com o mesmo slug. */
  group_color?: string | null;
  description: string | null;
  internal_notes: string | null;
  code_locked?: boolean;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  is_addon?: boolean;
  /** Taxa de Medicação IM/IV/SC (grupo Clínica). Migration 106. */
  is_encounter_application?: boolean;
  /** Aparece em Serviços realizados. Migration 216. Independente da taxa de Medicação. */
  list_in_encounter_services?: boolean;
  /** fixed = valor de catálogo; variable = permite alterar na cobrança. Migration 108. */
  price_mode?: 'fixed' | 'variable';
  price_min?: number | null;
  price_max?: number | null;
  /**
   * Override de checklist operacional (Banho & Tosa). Migration 116.
   * `null` / ausente = herda o template do grupo.
   */
  checklist_items?: HubServiceChecklistItem[] | null;
}

export type HubServiceChecklistItem = {
  /** Omitir ou vazio: o backend gera a chave a partir do label. */
  key?: string;
  label: string;
  default_checked?: boolean;
};

export type HubServiceGroup = HubServiceType['service_group'];

function listUrl(
  clinicId: string,
  bustCache: boolean,
  includeArchived: boolean,
  addonsOnly?: boolean
): string {
  const q = new URLSearchParams({ clinic_id: clinicId });
  if (bustCache) q.set('_', String(Date.now()));
  if (includeArchived) q.set('include_archived', 'true');
  if (addonsOnly) q.set('addons_only', 'true');
  return `${basePath}?${q.toString()}`;
}

export const hubServiceTypesApi = {
  async list(
    clinicId: string,
    bustCache = false,
    includeArchived = false,
    addonsOnly = false
  ): Promise<{ service_types: HubServiceType[] }> {
    return apiRequest(listUrl(clinicId, bustCache, includeArchived, addonsOnly)) as Promise<{
      service_types: HubServiceType[];
    }>;
  },

  async create(payload: {
    clinic_id: string;
    name: string;
    service_group: string;
    cost_amount: number;
    sale_amount: number;
    default_duration_minutes?: number | null;
    description?: string | null;
    allow_scheduling?: boolean;
    internal_notes?: string | null;
    code?: string;
    pricing_matrix?: HubServicePricingMatrix | null;
    pickup_price_scope?: 'round_trip' | 'per_leg';
    is_addon?: boolean;
    is_encounter_application?: boolean;
    list_in_encounter_services?: boolean;
    price_mode?: 'fixed' | 'variable';
    price_min?: number | null;
    price_max?: number | null;
    checklist_items?: HubServiceChecklistItem[] | null;
  }): Promise<{ service_type: HubServiceType }> {
    return apiRequest(basePath, {
      method: 'POST',
      body: JSON.stringify(payload),
    }) as Promise<{ service_type: HubServiceType }>;
  },

  async update(
    id: string,
    payload: {
      clinic_id: string;
      name?: string;
      service_group?: string;
      cost_amount?: number;
      sale_amount?: number;
      default_duration_minutes?: number | null;
      description?: string | null;
      allow_scheduling?: boolean;
      internal_notes?: string | null;
      code_locked?: boolean;
      active?: boolean;
      archived?: boolean;
      pricing_matrix?: HubServicePricingMatrix | null;
      pickup_price_scope?: 'round_trip' | 'per_leg';
      is_addon?: boolean;
      is_encounter_application?: boolean;
      list_in_encounter_services?: boolean;
      price_mode?: 'fixed' | 'variable';
      price_min?: number | null;
      price_max?: number | null;
      checklist_items?: HubServiceChecklistItem[] | null;
    }
  ): Promise<{
    service_type: HubServiceType;
    special_prices_sync?: { reviewed: number; auto_adjusted: number };
  }> {
    return apiRequest(`${basePath}/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }) as Promise<{
      service_type: HubServiceType;
      special_prices_sync?: { reviewed: number; auto_adjusted: number };
    }>;
  },
};
