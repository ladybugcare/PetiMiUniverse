import { apiRequest } from '@petimi/web-core';

export type HubRecebeIntent = {
  id: string;
  status: string;
  provider: string;
  channel?: string;
  source_type: 'comanda' | 'charge_bundle';
  source_id: string;
  amount_cents: number;
  checkout_url: string | null;
  valid_until: string;
  order_nsu: string;
  created_at: string;
};

export type HubRecebeException = {
  id: string;
  kind: string;
  status: string;
  intent_id?: string | null;
  provider_transaction_id?: string | null;
  payload?: Record<string, unknown>;
  created_at: string;
};

export const hubRecebeApi = {
  getStatus(clinicId: string) {
    return apiRequest(`/api/hub/recebe/status?clinic_id=${encodeURIComponent(clinicId)}`) as Promise<{
      addon: {
        slug: string;
        product_status: string;
        grant_status: string | null;
        feature_enabled: boolean;
      };
      config: {
        status: string;
        handle: string | null;
        has_api_key: boolean;
        api_key_masked: string | null;
        default_valid_hours: number;
      } | null;
    }>;
  },

  putInfinitePayConfig(body: {
    clinic_id: string;
    handle: string;
    api_key: string;
    default_valid_hours?: number;
  }) {
    return apiRequest('/api/hub/recebe/provider/infinitepay', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  createIntent(body: {
    clinic_id: string;
    source_type: 'comanda' | 'charge_bundle';
    source_id: string;
    receivable_ids: string[];
    description?: string;
    guardian_id?: string | null;
    force_new?: boolean;
    customer?: { name?: string; email?: string; phone_number?: string };
  }) {
    return apiRequest('/api/hub/recebe/intents', {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ intent: HubRecebeIntent; reused: boolean }>;
  },

  listIntents(clinicId: string, sourceType: 'comanda' | 'charge_bundle', sourceId: string) {
    const q = new URLSearchParams({
      clinic_id: clinicId,
      source_type: sourceType,
      source_id: sourceId,
    });
    return apiRequest(`/api/hub/recebe/intents?${q}`) as Promise<{ intents: HubRecebeIntent[] }>;
  },

  cancelIntent(intentId: string, clinicId: string) {
    return apiRequest(`/api/hub/recebe/intents/${encodeURIComponent(intentId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId }),
    }) as Promise<{ intent: HubRecebeIntent; already: boolean }>;
  },

  verifyManual(body: {
    clinic_id: string;
    order_nsu: string;
    transaction_nsu: string;
    slug: string;
    receipt_url?: string;
    capture_method?: 'pix' | 'credit_card';
  }) {
    return apiRequest('/api/hub/recebe/verify', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  listExceptions(clinicId: string) {
    return apiRequest(
      `/api/hub/recebe/exceptions?clinic_id=${encodeURIComponent(clinicId)}`,
    ) as Promise<{ exceptions: HubRecebeException[] }>;
  },

  resolveException(
    id: string,
    body: {
      clinic_id: string;
      action:
        | 'allocate_now'
        | 'grant_customer_credit'
        | 'mark_external_refund_done'
        | 'writeoff_after_refund';
      notes?: string;
      guardian_id?: string;
      credit_amount?: number;
    },
  ) {
    return apiRequest(`/api/hub/recebe/exceptions/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};
