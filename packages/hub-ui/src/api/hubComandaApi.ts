import { apiRequest, getApiBaseUrl, getSupabase } from '@petimi/web-core';

const base = '/api/hub/comandas';

export type HubComandaAllowedGuardian = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  role: string;
};

export type HubComandaGuardianEmbed = {
  id: string;
  full_name: string;
  phone?: string | null;
  email?: string | null;
};

export type HubComandaOriginType = 'appointment' | 'grooming_session' | 'quote' | 'encounter' | 'manual' | 'boarding_reservation' | 'package';

export type CancellationResolution = 'refund' | 'customer_credit' | 'keep_billing';

export type HubComandaManualLine = {
  description: string;
  quantity?: number;
  unit_amount: number;
  pet_id?: string | null;
};

export type HubComandaItem = {
  id: string;
  clinic_id: string;
  comanda_id: string;
  pet_id: string | null;
  /** Nome do pet (enriquecido pelo backend). */
  pet_name?: string | null;
  item_kind: string;
  hub_service_type_id?: string | null;
  hub_inventory_item_id?: string | null;
  hub_inventory_lot_id?: string | null;
  description: string;
  quantity: number;
  unit_amount: number;
  discount_amount: number;
  line_total: number;
  service_date?: string | null;
  origin_type?: string | null;
  origin_id?: string | null;
  sort_order: number;
  package_balance_id?: string | null;
};

export type HubComandaEditContext = 'caixa' | 'financeiro';

export type HubComandaEditScopes = {
  caixa: boolean;
  financeiro: boolean;
  locked_reason: 'closed' | 'paid_and_complete' | 'finance_handoff' | null;
  /** Comanda quitada/fechada: só permite ADICIONAR itens (adicional); reabre com saldo do adicional. */
  extras?: boolean;
};

export type HubComandaEventType =
  | 'item_added'
  | 'item_removed'
  | 'item_updated'
  | 'items_synced'
  | 'sale_date_set';

export type HubComandaEvent = {
  id: string;
  event_type: HubComandaEventType;
  title: string;
  body?: string | null;
  created_at: string;
  edit_context?: 'caixa' | 'financeiro' | null;
};

/** Pagamento individual para a timeline da comanda (não agregar métodos). */
export type HubComandaTimelinePayment = {
  id: string;
  amount: number;
  payment_method: string;
  status: string;
  payment_date: string;
};

export type HubComandaPendingPriceApproval = {
  kind: 'surgery_service' | 'hospitalization_charge' | 'encounter_service';
  id: string;
  parent_id: string;
  service_name: string;
  unit_amount: number;
  quantity: number;
};

export type HubComandaDetailResponse = {
  comanda: Record<string, unknown>;
  items: HubComandaItem[];
  open_item_ids: string[];
  invoiced_item_ids: string[];
  /** Itens com devolução física registrada (histórico preservado). */
  returned_item_ids?: string[];
  active_receivable_ids?: string[];
  /** Pago líquido efetivo (posted − refunds de linha). */
  paid_total?: number;
  balance_due?: number;
  /** Líquido vigente (após devoluções comerciais) + itens abertos. */
  net_total?: number;
  returned_amount?: number;
  posted_total?: number;
  line_refunds_total?: number;
  /** Totais internos de taxa da maquininha (não expor ao tutor). */
  card_gross_total?: number;
  card_fee_total?: number;
  card_net_total?: number;
  card_without_fee_gross_total?: number;
  operational_complete?: boolean;
  /** Bloqueio estável de handoff (ex.: COMMISSION_EXECUTOR_REQUIRED). */
  handoff_block_code?: string | null;
  /** Linhas com regra de comissão ainda sem executor (não bloqueia receber agora). */
  executor_pending?: boolean;
  edit_scopes?: HubComandaEditScopes;
  allowed_guardians?: HubComandaAllowedGuardian[];
  pets?: HubPublicComandaPet[];
  package_balances_by_item_id?: Record<string, Array<Record<string, unknown>>>;
  events?: HubComandaEvent[];
  /** Lançamentos de pagamento (posted/reversed) para a timeline — um por método/valor. */
  payments?: HubComandaTimelinePayment[];
  pending_price_approvals?: HubComandaPendingPriceApproval[];
  origin_starts_at?: string | null;
  sale_date_events?: Array<{
    id: string;
    previous_sale_date: string | null;
    sale_date: string | null;
    reason: string | null;
    actor_user_id: string | null;
    created_at: string;
  }>;
};

export type HubComandaPetEmbed = HubPublicComandaPet;

export type HubPublicComandaPet = {
  id: string;
  name: string;
  species: string;
  breed: string | null;
  size_tier: string;
  sex?: string | null;
  /** Foto cadastrada do pet; nunca usar stock genérico no frontend. */
  avatar_url?: string | null;
};

export type HubPublicClinicEmbed = {
  name: string | null;
  photo_url?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
};

export type HubPublicComandaResponse = {
  comanda: Record<string, unknown> & { clinic?: HubPublicClinicEmbed | null };
  items: HubComandaItem[];
  pets?: HubPublicComandaPet[];
  paid_total?: number;
  balance_due?: number;
  /** Checkout Petmi Recebe — só quando há intent open com link válido. */
  payment_checkout_url?: string | null;
  payment_provider?: 'infinitepay' | 'mercadopago' | null;
};

export type HubComandaPackageLine = {
  package_id: string;
  pet_id: string;
};

export type HubComandaOpenBody = {
  clinic_id: string;
  origin_type: HubComandaOriginType;
  /** Obrigatório exceto para `origin_type: 'manual'`. */
  origin_id?: string;
  package_id?: string;
  pet_id?: string | null;
  /** Um ou mais pets — uma linha de pacote por pet na mesma comanda (mesmo pacote). */
  pet_ids?: string[];
  /** Linhas pet + pacote — permite pacotes diferentes na mesma venda. */
  package_lines?: HubComandaPackageLine[];
  /** Null/omit = venda avulsa de balcão (sem tutor). */
  guardian_id?: string | null;
  unit_id?: string | null;
  manual_lines?: HubComandaManualLine[];
  hub_case_id?: string | null;
  hub_encounter_id?: string | null;
  /** Recorte do detalhe. Omitir = checkout (abrir comanda). `full` só se o caller precisar da ficha. */
  scope?: 'checkout' | 'full';
};

export type HubComandaDetailScope = 'full' | 'checkout';

function appendComandaDetailScope(q: URLSearchParams, scope?: HubComandaDetailScope): void {
  if (scope === 'checkout') q.set('scope', 'checkout');
}

export function isTransientComandaOpenError(error: unknown): boolean {
  const msg = String((error as Error)?.message ?? '');
  return (
    /Não foi possível conectar ao servidor/i.test(msg) ||
    /demorou muito para responder/i.test(msg) ||
    /Failed to fetch/i.test(msg) ||
    /NetworkError/i.test(msg)
  );
}

/** Erros em que a comanda ativa já existe — deve reabrir por origem, não falhar o clique. */
export function isExistingOpenComandaError(error: unknown): boolean {
  const msg = String((error as Error)?.message ?? '');
  return (
    /Já existe comanda aberta/i.test(msg) ||
    /uniq_hub_comandas_active_origin/i.test(msg) ||
    (/duplicate key/i.test(msg) && /origin/i.test(msg))
  );
}

// ── Settle v1 (G-04) — tipos do preview e do POST /settle ─────────────────

export type SettlementReceivableLine = {
  id: string;
  description: string;
  quantity: number;
  unit_amount: number;
  line_total: number;
  pet_id: string | null;
  comanda_item_id: string | null;
};

export type SettlementReceivablePreview = {
  receivable_id: string;
  created_at: string | null;
  due_date: string | null;
  status: string;
  original_amount: number;
  final_amount: number;
  paid_amount: number;
  balance_amount: number;
  lines: SettlementReceivableLine[];
};

export type SettlementOpenItemPreview = {
  id: string;
  description: string;
  quantity: number;
  unit_amount: number;
  line_total: number;
  pet_id: string | null;
  origin_type: string | null;
  origin_id: string | null;
  item_kind: string | null;
};

export type SettlementActivePaymentLink = {
  intent_id: string;
  checkout_url: string | null;
  amount_cents: number;
  valid_until: string | null;
  status: string;
  channel?: string | null;
  provider?: string | null;
};

export type SettlementPreview = {
  comanda_id: string;
  clinic_id: string;
  balance_due: number;
  open_net: number;
  header_discount_on_open: number;
  receivables: SettlementReceivablePreview[];
  open_items: SettlementOpenItemPreview[];
  open_item_ids: string[];
  active_receivable_ids: string[];
  preview_token: string;
  allow_by_pet: boolean;
  origin_in_sync: boolean;
  /** Aviso não bloqueante: item faturado cuja origem ainda existe com qtd/valor diferente. */
  origin_divergence?: Array<{ origin_key: string; message: string }>;
  settle_available: boolean;
  active_payment_link: SettlementActivePaymentLink | null;
  paid_total: number;
  total_amount: number;
  net_total: number;
};

export type SettleComandaPaymentInput = {
  amount: number;
  payment_method: string;
  cash_session_id?: string | null;
  installments?: number;
  tendered_amount?: number | null;
  payment_transaction_id?: string;
  notes?: string | null;
  card_fee_rate_percent?: number | null;
  card_fee_amount?: number | null;
  net_amount?: number | null;
};

export type SettleComandaBody = {
  clinic_id: string;
  idempotency_key: string;
  mode: 'receive' | 'bill_only';
  preview_token: string;
  expected_balance_due: number;
  acknowledge_active_payment_link?: boolean;
  grouping?: 'all' | 'by_pet' | 'manual';
  manual_groups?: { item_ids: string[] }[];
  tutor_items_group_index?: number | null;
  due_date?: string | null;
  payments?: SettleComandaPaymentInput[];
  sale_date?: string | null;
  sale_date_reason?: string | null;
  cash_disposition?: 'drawer_today' | 'already_closed' | null;
};

export type SettleComandaResponse = {
  replayed: boolean;
  settlement_id: string;
  receivable_ids: string[];
  payment_ids: string[];
  comanda: Record<string, unknown>;
  detail?: HubComandaDetailResponse | null;
};

async function postOpenComanda(body: HubComandaOpenBody): Promise<HubComandaDetailResponse> {
  return apiRequest(`${base}/open`, { method: 'POST', body: JSON.stringify(body) }) as Promise<HubComandaDetailResponse>;
}

export const hubComandaApi = {
  async openComanda(body: HubComandaOpenBody): Promise<HubComandaDetailResponse> {
    try {
      return await postOpenComanda(body);
    } catch (error) {
      if (body.origin_id && isExistingOpenComandaError(error)) {
        return hubComandaApi.getComandaByOrigin({
          clinic_id: body.clinic_id,
          origin_type: body.origin_type,
          origin_id: body.origin_id,
          scope: body.scope,
        });
      }
      if (!isTransientComandaOpenError(error) || !body.origin_id) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        return await postOpenComanda(body);
      } catch (retryError) {
        if (isExistingOpenComandaError(retryError)) {
          return hubComandaApi.getComandaByOrigin({
            clinic_id: body.clinic_id,
            origin_type: body.origin_type,
            origin_id: body.origin_id,
            scope: body.scope,
          });
        }
        if (!isTransientComandaOpenError(retryError)) throw retryError;
        return hubComandaApi.getComandaByOrigin({
          clinic_id: body.clinic_id,
          origin_type: body.origin_type,
          origin_id: body.origin_id,
          scope: body.scope,
        });
      }
    }
  },

  async getComandaByOrigin(params: {
    clinic_id: string;
    origin_type: HubComandaOriginType;
    origin_id: string;
    scope?: HubComandaDetailScope;
  }): Promise<HubComandaDetailResponse> {
    const q = new URLSearchParams({
      clinic_id: params.clinic_id,
      origin_type: params.origin_type,
      origin_id: params.origin_id,
    });
    appendComandaDetailScope(q, params.scope);
    return apiRequest(`${base}/by-origin?${q}`) as Promise<HubComandaDetailResponse>;
  },

  async getComandaDetail(
    comandaId: string,
    clinicId: string,
    opts?: { scope?: HubComandaDetailScope },
  ): Promise<HubComandaDetailResponse> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    appendComandaDetailScope(q, opts?.scope);
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}?${q}`) as Promise<HubComandaDetailResponse>;
  },

  async syncComandaFromOrigin(
    comandaId: string,
    clinicId: string,
    editContext: HubComandaEditContext = 'caixa',
  ): Promise<HubComandaDetailResponse> {
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}/sync-from-origin`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, edit_context: editContext }),
    }) as Promise<HubComandaDetailResponse>;
  },

  async applyPackage(
    comandaId: string,
    body: {
      clinic_id: string;
      item_id: string;
      package_balance_id: string | null;
      edit_context?: HubComandaEditContext;
    }
  ): Promise<HubComandaDetailResponse> {
    const res = (await apiRequest(`${base}/${encodeURIComponent(comandaId)}/apply-package`, {
      method: 'POST',
      body: JSON.stringify(body),
    })) as { detail?: HubComandaDetailResponse } & HubComandaDetailResponse;
    // API responde `{ detail: ... }`; aceita também o payload direto por compatibilidade.
    return (res?.detail ?? res) as HubComandaDetailResponse;
  },

  // ── Settle v1 (G-04): liquidação atômica da comanda (saldo = itens abertos + recebíveis) ─

  async getSettlementPreview(
    comandaId: string,
    clinicId: string,
    opts?: { originCheck?: boolean },
  ): Promise<SettlementPreview> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.originCheck === false) q.set('origin_check', '0');
    return apiRequest(
      `${base}/${encodeURIComponent(comandaId)}/settlement-preview?${q}`,
    ) as Promise<SettlementPreview>;
  },

  async settleComanda(
    comandaId: string,
    body: SettleComandaBody,
  ): Promise<SettleComandaResponse> {
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}/settle`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<SettleComandaResponse>;
  },

  async correctSaleDate(
    comandaId: string,
    body: { clinic_id: string; sale_date: string; reason: string },
  ): Promise<HubComandaDetailResponse> {
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}/sale-date`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }) as Promise<HubComandaDetailResponse>;
  },

  async checkout(
    comandaId: string,
    body: {
      clinic_id: string;
      grouping: 'all' | 'by_pet' | 'manual';
      manual_groups?: { item_ids: string[] }[];
      tutor_items_group_index?: number | null;
      action: 'receive_now' | 'leave_pending' | 'cancel';
      due_date?: string | null;
      payment_timing?: 'on_checkout' | 'advance';
      payments?: Array<{
        group_index: number;
        amount: number;
        payment_method:
          | 'pix'
          | 'cash'
          | 'credit_card'
          | 'debit_card'
          | 'transfer'
          | 'payment_link'
          | 'customer_credit';
        cash_session_id?: string | null;
        installments?: number;
        idempotency_key?: string | null;
        tendered_amount?: number | null;
      }>;
      waive_reason?: string;
      sale_date?: string | null;
      sale_date_reason?: string | null;
      cash_disposition?: 'drawer_today' | 'already_closed' | null;
    }
  ): Promise<{ comanda: unknown; receivable_ids: string[]; detail: HubComandaDetailResponse }> {
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}/checkout`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ comanda: unknown; receivable_ids: string[]; detail: HubComandaDetailResponse }>;
  },

  async listComandas(params: {
    clinic_id: string;
    unit_id?: string;
    status?: 'aberta' | 'fechada' | 'cancelada';
    hub_case_id?: string;
    cancellation_pending?: boolean;
    /**
     * true = enrich completo (cura + operacional).
     * 'light' = guardian/pet/labels + saldo aproximado, sem N+1 (caixa).
     */
    enrich?: boolean | 'light';
  }): Promise<{ comandas: Array<Record<string, unknown>> }> {
    const q = new URLSearchParams({ clinic_id: params.clinic_id });
    if (params.unit_id) q.set('unit_id', params.unit_id);
    if (params.status) q.set('status', params.status);
    if (params.hub_case_id) q.set('hub_case_id', params.hub_case_id);
    if (params.cancellation_pending) q.set('cancellation_pending', 'true');
    if (params.enrich === 'light') q.set('enrich', 'light');
    else if (params.enrich) q.set('enrich', 'true');
    return apiRequest(`${base}?${q}`) as Promise<{ comandas: Array<Record<string, unknown>> }>;
  },

  async getCancellationPendingCount(clinicId: string, unitId?: string): Promise<{ count: number }> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (unitId) q.set('unit_id', unitId);
    return apiRequest(`${base}/cancellation-pending-count?${q}`) as Promise<{ count: number }>;
  },

  async listCancellationPending(params: {
    clinic_id: string;
    unit_id?: string;
  }): Promise<{ comandas: Array<Record<string, unknown>> }> {
    return hubComandaApi.listComandas({ ...params, cancellation_pending: true });
  },

  async resolveCancellation(
    comandaId: string,
    body: {
      clinic_id: string;
      resolution: CancellationResolution;
      reason: string;
      cash_session_id?: string | null;
      idempotency_key: string;
    }
  ): Promise<{ comanda: unknown; detail: HubComandaDetailResponse; replayed?: boolean }> {
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}/resolve-cancellation`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ comanda: unknown; detail: HubComandaDetailResponse; replayed?: boolean }>;
  },

  // ── Itens de comanda (adicionar/editar/remover manualmente) ─────────────

  async addItems(
    comandaId: string,
    body: {
      clinic_id: string;
      edit_context?: HubComandaEditContext;
      idempotency_key?: string;
      items: Array<{
        pet_id?: string | null;
        hub_service_type_id?: string | null;
        hub_inventory_item_id?: string | null;
        hub_inventory_lot_id?: string | null;
        description: string;
        quantity?: number;
        unit_amount: number;
        discount_amount?: number;
        item_kind?: 'service' | 'product' | 'fee';
      }>;
    }
  ): Promise<HubComandaDetailResponse> {
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}/items`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<HubComandaDetailResponse>;
  },

  async patchItem(
    comandaId: string,
    itemId: string,
    body: {
      clinic_id: string;
      edit_context?: HubComandaEditContext;
      description?: string;
      quantity?: number;
      unit_amount?: number;
      discount_amount?: number;
      hub_inventory_lot_id?: string | null;
    }
  ): Promise<HubComandaDetailResponse> {
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }) as Promise<HubComandaDetailResponse>;
  },

  async deleteItem(
    comandaId: string,
    itemId: string,
    clinicId: string,
    editContext: HubComandaEditContext = 'caixa',
  ): Promise<HubComandaDetailResponse> {
    const q = new URLSearchParams({ clinic_id: clinicId, edit_context: editContext });
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}/items/${encodeURIComponent(itemId)}?${q}`, {
      method: 'DELETE',
    }) as Promise<HubComandaDetailResponse>;
  },

  async suggestItemPrice(body: {
    clinic_id: string;
    hub_service_type_id: string;
    pet: { size_tier?: string; birth_date?: string | null; coat_type?: string | null };
  }): Promise<{ unit_price: number; applied_porte: string | null; applied_coat_type: string | null }> {
    return apiRequest(`${base}/suggest-item-price`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ unit_price: number; applied_porte: string | null; applied_coat_type: string | null }>;
  },

  // ── Checkout em conjunto (várias comandas do mesmo tutor) ────────────────

  async checkoutBulk(body: {
    clinic_id: string;
    unit_id?: string | null;
    comanda_ids: string[];
    grouping?: 'all' | 'by_pet';
    action: 'receive_now' | 'leave_pending' | 'cancel';
    due_date?: string | null;
    payment_timing?: 'on_checkout' | 'advance';
    payment_method?: string | null;
    cash_session_id?: string | null;
    /** Mapa comanda_id|receivable_id → uuid de idempotência por pagamento. */
    idempotency_keys?: Record<string, string>;
  }): Promise<{
    results: Array<{ comanda_id: string; receivable_ids: string[]; error?: string }>;
    partial_errors: boolean;
  }> {
    const n = body.comanda_ids?.length ?? 1;
    // Backend processa em série; o default 30s do cliente corta lotes com 2+ comandas.
    const timeoutMs = Math.min(180_000, 40_000 + Math.max(1, n) * 30_000);
    return apiRequest(`${base}/checkout-bulk`, {
      method: 'POST',
      body: JSON.stringify(body),
      timeoutMs,
    }) as Promise<{
      results: Array<{ comanda_id: string; receivable_ids: string[]; error?: string }>;
      partial_errors: boolean;
    }>;
  },

  async updateComanda(
    comandaId: string,
    body: {
      clinic_id: string;
      edit_context?: HubComandaEditContext;
      discount_amount?: number;
      notes?: string | null;
      finance_notes?: string | null;
      client_notes?: string | null;
      guardian_id?: string;
    },
  ): Promise<HubComandaDetailResponse> {
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }) as Promise<HubComandaDetailResponse>;
  },

  async ensurePublicToken(comandaId: string, clinicId: string): Promise<{ public_token: string }> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    return apiRequest(`${base}/${encodeURIComponent(comandaId)}/public-token?${q}`, {
      method: 'POST',
    }) as Promise<{ public_token: string }>;
  },

  publicLink(token: string): string {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return `${origin}/comanda/${token}`;
  },

  async fetchPublicComanda(token: string): Promise<HubPublicComandaResponse> {
    const res = await fetch(`${getApiBaseUrl()}/api/public/comandas/${encodeURIComponent(token)}`);
    const data = (await res.json().catch(() => ({}))) as HubPublicComandaResponse & { error?: string };
    if (!res.ok) throw new Error(data.error || 'Não foi possível carregar a comanda');
    return data;
  },
};

async function fetchHubComandaPdfBlob(comandaId: string, clinicId: string): Promise<Blob> {
  const token = (await getSupabase().auth.getSession()).data.session?.access_token;
  if (!token) throw new Error('Sessão expirada. Faça login novamente.');
  const url = `${getApiBaseUrl()}${base}/${encodeURIComponent(comandaId)}/pdf?${new URLSearchParams({ clinic_id: clinicId })}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string })?.error || 'Falha ao gerar PDF');
  }
  return res.blob();
}

async function fetchHubComandaCupomPdfBlob(comandaId: string, clinicId: string): Promise<Blob> {
  const token = (await getSupabase().auth.getSession()).data.session?.access_token;
  if (!token) throw new Error('Sessão expirada. Faça login novamente.');
  const url = `${getApiBaseUrl()}${base}/${encodeURIComponent(comandaId)}/cupom.pdf?${new URLSearchParams({ clinic_id: clinicId })}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string })?.error || 'Falha ao gerar cupom');
  }
  return res.blob();
}

export async function openHubComandaPdf(comandaId: string, clinicId: string): Promise<void> {
  const blob = await fetchHubComandaPdfBlob(comandaId, clinicId);
  const objectUrl = URL.createObjectURL(blob);
  window.open(objectUrl, '_blank', 'noopener,noreferrer');
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000);
}

export async function downloadHubComandaPdf(comandaId: string, clinicId: string): Promise<void> {
  const blob = await fetchHubComandaPdfBlob(comandaId, clinicId);
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = `comanda-${comandaId.slice(0, 8)}.pdf`;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000);
}

/**
 * Abre o cupom térmico (largura conforme Configurações → Impressão) e aciona
 * o diálogo de impressão do navegador. O SO ainda pede confirmação — o web não
 * permite envio silencioso à impressora.
 */
export async function openHubComandaCupomPdf(comandaId: string, clinicId: string): Promise<void> {
  const blob = await fetchHubComandaCupomPdfBlob(comandaId, clinicId);
  const objectUrl = URL.createObjectURL(blob);

  // Sem noopener: precisamos da referência da janela para chamar print().
  const printWindow = window.open(objectUrl, '_blank');
  if (!printWindow) {
    URL.revokeObjectURL(objectUrl);
    throw new Error('Pop-up bloqueado. Permita pop-ups para este site e tente de novo.');
  }

  try {
    printWindow.opener = null;
  } catch {
    /* ignore */
  }

  let printed = false;
  const triggerPrint = () => {
    if (printed || printWindow.closed) return;
    printed = true;
    try {
      printWindow.focus();
      printWindow.print();
    } catch {
      // Visualizador de PDF pode restringir print(); a aba permanece aberta para impressão manual.
    }
  };

  try {
    printWindow.addEventListener('load', () => {
      window.setTimeout(triggerPrint, 300);
    });
  } catch {
    /* ignore — alguns viewers não expõem addEventListener de forma confiável */
  }
  // Fallback: blob PDF às vezes não dispara load de forma confiável.
  window.setTimeout(triggerPrint, 1000);

  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000);
}
