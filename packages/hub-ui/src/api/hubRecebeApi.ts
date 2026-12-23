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
  request_payload?: Record<string, unknown> | null;
  /**
   * Situação do pagamento persistida no Hub para este intent.
   * pending: nenhum pagamento recebido.
   * paid: pagamento recebido e lançado, ou intent encerrado como completed.
   * received_unallocated: pagamento recebido, ainda sem lançamento concluído.
   * needs_review: pagamento recebido e encaminhado para revisão.
   * refund_reported: estorno externo registrado.
   * A consulta lê o estado gravado no Hub e não consulta a InfinitePay.
   */
  payment_state?:
    | 'pending'
    | 'paid'
    | 'received_unallocated'
    | 'needs_review'
    | 'refund_reported';
};

export type HubRecebeException = {
  id: string;
  kind: string;
  category?: 'allocation_failure' | 'financial_divergence' | 'nsu_collision' | 'external_refund' | 'other';
  status: string;
  intent_id?: string | null;
  provider_transaction_id?: string | null;
  payload?: Record<string, unknown>;
  created_at: string;
};

export type HubRecebeTapHandoff = {
  id: string;
  status: string;
  expires_at: string;
  claimed_at?: string | null;
  return_payload?: Record<string, string> | null;
  created_at?: string;
};

export type HubRecebeTapTransaction = {
  id: string;
  transaction_nsu: string;
  capture_method: string | null;
  installments: number | null;
  accounting_status: string;
  amount_cents: number;
  provider_status?: string;
};

export type HubRecebeMercadoPagoConnection = {
  status: string;
  account_nickname: string | null;
  user_id_suffix: string | null;
  charges_available: boolean;
  verification_required?: boolean;
  manual_reconciliation_required?: boolean;
  pending_operations?: boolean;
  disconnect_blocked?: boolean;
};

export type HubRecebeMercadoPagoStatus = {
  feature_enabled: boolean;
  oauth_feature_enabled: boolean;
  available: boolean;
  connection: HubRecebeMercadoPagoConnection;
};

export type HubRecebeCheckoutProvider = {
  id: 'infinitepay' | 'mercadopago';
  name: string;
  eligible: boolean;
  configured: boolean;
  status: string;
  reason?: string | null;
  message?: string | null;
};

export type HubRecebeCheckoutEligibility = {
  eligible_providers: Array<'infinitepay' | 'mercadopago'>;
  providers: HubRecebeCheckoutProvider[];
};

export type HubRecebeProviderStatus = {
  id: 'infinitepay' | 'mercadopago';
  name: string;
  configured: boolean;
  status: string;
  charges_available?: boolean;
  oauth_feature_enabled?: boolean;
  charge_feature_enabled?: boolean;
  unavailable_reason?: string | null;
  unavailable_message?: string | null;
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
      tap_env_enabled?: boolean;
      tap_enabled?: boolean;
      config: {
        status: string;
        handle: string | null;
        has_api_key: boolean;
        api_key_masked: string | null;
        default_valid_hours: number;
        infinite_tap_enabled?: boolean;
        doc_number?: string | null;
      } | null;
      mercadopago?: HubRecebeMercadoPagoStatus;
      checkout?: HubRecebeCheckoutEligibility;
      providers?: HubRecebeProviderStatus[];
    }>;
  },

  startMercadoPagoOAuth(body: { clinic_id: string }) {
    return apiRequest('/api/hub/recebe/mercadopago/oauth/start', {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ authorization_url: string; expires_at: string }>;
  },

  deactivateMercadoPago(clinicId: string) {
    return apiRequest('/api/hub/recebe/mercadopago/deactivate', {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId }),
    }) as Promise<{ connection: HubRecebeMercadoPagoConnection }>;
  },

  disconnectMercadoPago(clinicId: string) {
    return apiRequest('/api/hub/recebe/mercadopago/disconnect', {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId }),
    }) as Promise<{ connection: HubRecebeMercadoPagoConnection }>;
  },

  putInfinitePayConfig(body: {
    clinic_id: string;
    handle: string;
    api_key?: string;
    default_valid_hours?: number;
    infinite_tap_enabled?: boolean;
    doc_number?: string | null;
  }) {
    return apiRequest('/api/hub/recebe/provider/infinitepay', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  prepareComandaReceivables(
    comandaId: string,
    body: {
      clinic_id: string;
      sale_date?: string | null;
      sale_date_reason?: string | null;
      due_date?: string | null;
      grouping?: 'all' | 'by_pet';
      tutor_items_group_index?: number | null;
      force_new?: boolean;
    },
  ) {
    return apiRequest(
      `/api/hub/recebe/comandas/${encodeURIComponent(comandaId)}/prepare-receivables`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ) as Promise<{
      receivable_ids: string[];
      billed: boolean;
      reused_open_intent: boolean;
      open_intent: { id: string; channel: string; status: string; amount_cents: number } | null;
    }>;
  },

  createIntent(body: {
    clinic_id: string;
    source_type: 'comanda' | 'charge_bundle';
    source_id: string;
    receivable_ids: string[];
    description?: string;
    guardian_id?: string | null;
    force_new?: boolean;
    provider?: 'infinitepay' | 'mercadopago';
    customer?: { name?: string; email?: string; phone_number?: string };
  }) {
    return apiRequest('/api/hub/recebe/intents', {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ intent: HubRecebeIntent; reused: boolean }>;
  },

  listIntents(
    clinicId: string,
    sourceType: 'comanda' | 'charge_bundle',
    sourceId: string,
    options?: { fresh?: boolean },
  ) {
    const q = new URLSearchParams({
      clinic_id: clinicId,
      source_type: sourceType,
      source_id: sourceId,
    });
    return apiRequest(`/api/hub/recebe/intents?${q}`, {
      skipCache: options?.fresh === true,
    }) as Promise<{ intents: HubRecebeIntent[] }>;
  },

  cancelIntent(intentId: string, clinicId: string) {
    return apiRequest(`/api/hub/recebe/intents/${encodeURIComponent(intentId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId }),
    }) as Promise<{ intent: HubRecebeIntent; already: boolean }>;
  },

  createTapIntent(body: {
    clinic_id: string;
    source_type: 'comanda';
    source_id: string;
    receivable_ids: string[];
    payment_method: 'credit' | 'debit';
    installments?: number;
    amount_cents?: number;
    guardian_id?: string | null;
  }) {
    return apiRequest('/api/hub/recebe/tap/intents', {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{
      intent: HubRecebeIntent;
      qr_url: string;
      handoff_id: string;
      handoff_expires_at: string;
    }>;
  },

  getTapIntent(intentId: string, clinicId: string) {
    return apiRequest(
      `/api/hub/recebe/tap/intents/${encodeURIComponent(intentId)}?clinic_id=${encodeURIComponent(clinicId)}`,
    ) as Promise<{
      intent: HubRecebeIntent;
      handoff: HubRecebeTapHandoff | null;
      transaction: HubRecebeTapTransaction | null;
    }>;
  },

  reissueTapHandoff(intentId: string, clinicId: string, expectedHandoffId?: string | null) {
    return apiRequest(`/api/hub/recebe/tap/intents/${encodeURIComponent(intentId)}/handoff`, {
      method: 'POST',
      body: JSON.stringify({
        clinic_id: clinicId,
        ...(expectedHandoffId ? { expected_handoff_id: expectedHandoffId } : {}),
      }),
    }) as Promise<{ qr_url: string; handoff_id: string; handoff_expires_at: string }>;
  },

  claimTapHandoff(clinicId: string, token: string) {
    return apiRequest('/api/hub/recebe/tap/handoffs/claim', {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, token }),
    }) as Promise<{
      handoff_id: string;
      intent_id: string;
      amount_cents: number;
      payment_method: 'credit' | 'debit';
      installments: number;
      deeplink: string;
      order_nsu: string;
    }>;
  },

  previewPublicTapHandoff(token: string) {
    return apiRequest('/api/public/recebe/tap/handoffs/preview', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }) as Promise<{
      handoff_id: string;
      status: string;
      expires_at: string;
      amount_cents: number;
      payment_method: 'credit' | 'debit';
      installments: number;
      expired: boolean;
      intent_open: boolean;
    }>;
  },

  claimPublicTapHandoff(token: string, deviceKey: string) {
    return apiRequest('/api/public/recebe/tap/handoffs/claim', {
      method: 'POST',
      body: JSON.stringify({ token, device_key: deviceKey }),
    }) as Promise<{
      handoff_id: string;
      status: string;
      amount_cents: number;
      payment_method: 'credit' | 'debit';
      installments: number;
      deeplink: string;
      recovered: boolean;
    }>;
  },

  returnPublicTapHandoff(body: {
    handoff_id: string;
    return_credential?: string;
    order_id?: string;
    nsu?: string;
    aut?: string;
    card_brand?: string;
    handle?: string;
    merchant_document?: string;
    warning?: string;
    amount?: string;
    payment_method?: string;
    installments?: string;
  }) {
    return apiRequest('/api/public/recebe/tap/handoffs/return', {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ persisted: true; allocated: false; idempotent: boolean; conflict: boolean }>;
  },

  returnTapHandoff(body: {
    clinic_id: string;
    handoff_id: string;
    order_id?: string;
    nsu?: string;
    aut?: string;
    card_brand?: string;
    handle?: string;
    merchant_document?: string;
    warning?: string;
  }) {
    return apiRequest('/api/hub/recebe/tap/handoffs/return', {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ allocated: false; handoff: { id: string; status: string } }>;
  },

  cancelTapIntent(intentId: string, clinicId: string) {
    return apiRequest(`/api/hub/recebe/tap/intents/${encodeURIComponent(intentId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId }),
    }) as Promise<{ intent: HubRecebeIntent; already: boolean }>;
  },

  confirmTapIntent(
    intentId: string,
    body: {
      clinic_id: string;
      nsu: string;
      aut?: string | null;
      amount_cents?: number;
      capture_method?: 'credit_card' | 'debit_card' | 'credit' | 'debit';
      installments?: number;
      handle?: string | null;
      merchant_document?: string | null;
    },
  ) {
    return apiRequest(`/api/hub/recebe/tap/intents/${encodeURIComponent(intentId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ already: boolean; allocated: boolean; reason?: string }>;
  },

  confirmTapNoPayment(intentId: string, clinicId: string, notes: string) {
    return apiRequest(`/api/hub/recebe/tap/intents/${encodeURIComponent(intentId)}/no-payment`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, notes }),
    });
  },

  reportTapExternalRefund(intentId: string, clinicId: string, notes: string) {
    return apiRequest(`/api/hub/recebe/tap/intents/${encodeURIComponent(intentId)}/external-refund`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, notes }),
    });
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
