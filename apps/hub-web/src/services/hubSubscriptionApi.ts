import { apiRequest } from '@petimi/web-core';

export type HubPaidPlan = {
  slug: string;
  name: string;
  description: string | null;
  max_units: number | null;
  max_users: number | null;
  monthly_price_cents: number | null;
  sort_order: number;
};

export type SoloPrimaryModule = 'clinic' | 'grooming' | 'boarding' | 'pickup';

/** Visão operacional (colaborador) ou comercial (CADMIN). */
export type HubSubscriptionMe = {
  mercado_pago_configured: boolean;
  can_checkout: boolean;
  can_sync?: boolean;
  can_manage_billing?: boolean;
  can_start_trial?: boolean;
  /** Clínica em HUB_BILLING_HOMOLOG_CLINIC_IDS — libera trial/checkout no FE. */
  billing_homolog?: boolean;
  mode: 'beta_only' | 'catalog';
  paid_plans: HubPaidPlan[];
  subscription: {
    status: string;
    is_beta: boolean;
    founder_program_member?: boolean;
    base_plan_slug: string | null;
    enabled_modules: string[];
    disabled_operational_areas?: string[];
    access_mode: string;
    commercial_restriction?: string | null;
    notice_code?: string | null;
    max_units: number | null;
    max_users: number | null;
    usage?: { units: number; users: number };
    capacity_users?: {
      active_seats: number;
      reserved_seats: number;
      consumed_seats: number;
      available_seats: number | null;
      exceeded: boolean;
    };
    limits_exceeded?: { units: boolean; users: boolean };
    plan_config?: {
      default_modules?: string[];
      locked_modules?: boolean;
      disabled_operational_areas?: string[];
      unit_label?: string;
    } | null;
    /** Só CADMIN */
    beta_free_until?: string | null;
    plan_name?: string | null;
    monthly_price_cents?: number | null;
    override_monthly_cents?: number | null;
    chargeable_monthly_cents?: number | null;
    negotiated_plan_slug?: string | null;
    current_period_end?: string | null;
    access_grant_expires_at?: string | null;
    access_grant_origin?: string | null;
    canceled_at?: string | null;
    cancel_requested_at?: string | null;
    renewal_disabled?: boolean;
    access_ends_at?: string | null;
    has_mercadopago_link?: boolean;
    /** @deprecated não expor mp_preapproval_id */
    mp_preapproval_id?: string | null;
  } | null;
};

export type HubBillingPayment = {
  id: string;
  amount_cents: number;
  currency: string;
  status: string;
  payment_outcome: string | null;
  billing_period_key: string | null;
  period_applied: boolean;
  created_at: string;
  has_mp_payment: boolean;
};

export type HubProposalLifecycle = 'available' | 'applied' | 'history';

export type HubCommercialProposal = {
  id: string;
  version: number;
  status: string;
  /** available | applied | history — classificado no servidor. */
  lifecycle?: HubProposalLifecycle;
  title: string;
  notes: string | null;
  expires_at: string | null;
  accepted_at?: string | null;
  resulting_snapshot_id?: string | null;
  items?: Array<{
    item_kind: string;
    item_key: string;
    display_name: string;
    included: boolean;
    quantity?: number;
    unit_price_cents: number | null;
    is_gratuity: boolean;
  }>;
};

export type HubProposalsResponse = {
  has_proposals: boolean;
  available: HubCommercialProposal[];
  applied: HubCommercialProposal[];
  history: HubCommercialProposal[];
  proposals: HubCommercialProposal[];
};

export function formatPlanPrice(cents: number | null | undefined): string {
  if (cents == null) return 'A definir';
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export const hubSubscriptionApi = {
  me() {
    return apiRequest('/api/hub/subscription') as Promise<HubSubscriptionMe>;
  },

  checkout(
    planSlug: string,
    opts?: {
      idempotencyKey?: string;
      primaryModule?: SoloPrimaryModule;
      financialAuthorization?: boolean;
      /** E-mail do pagador no MP — não altera o cadastro Hub. */
      payerEmail?: string;
    },
  ) {
    const key =
      opts?.idempotencyKey ||
      (typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? `hub_checkout_${crypto.randomUUID().replace(/-/g, '')}`
        : `hub_checkout_${Date.now()}_${Math.random().toString(36).slice(2)}`);
    const body: Record<string, unknown> = {
      plan_slug: planSlug,
      idempotency_key: key,
    };
    if (opts?.primaryModule) body.primary_module = opts.primaryModule;
    if (opts?.financialAuthorization) body.financial_authorization = true;
    const payer = opts?.payerEmail?.trim();
    if (payer) body.payer_email = payer;
    return apiRequest('/api/hub/subscription/checkout', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Idempotency-Key': key },
    }) as Promise<{
      init_point: string;
      preapproval_id: string;
      checkout_intent_id?: string;
      reused?: boolean;
      external_reference?: string;
    }>;
  },

  startTrial() {
    return apiRequest('/api/hub/subscription/start-trial', { method: 'POST' }) as Promise<{
      subscription: HubSubscriptionMe['subscription'];
    }>;
  },

  cancel(reason?: string) {
    return apiRequest('/api/hub/subscription/cancel', {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    }) as Promise<{ subscription: HubSubscriptionMe['subscription'] }>;
  },

  payments() {
    return apiRequest('/api/hub/subscription/payments') as Promise<{ payments: HubBillingPayment[] }>;
  },

  proposals() {
    return apiRequest('/api/hub/subscription/proposals') as Promise<HubProposalsResponse>;
  },

  acceptProposal(proposalId: string) {
    return apiRequest(`/api/hub/subscription/proposals/${proposalId}/accept`, {
      method: 'POST',
      body: JSON.stringify({ financial_authorization: true }),
    }) as Promise<{
      proposal: HubCommercialProposal;
      subscription: HubSubscriptionMe['subscription'];
    }>;
  },

  /** Somente CADMIN — backend rejeita colaborador. */
  sync() {
    return apiRequest('/api/hub/subscription/sync', { method: 'POST' }) as Promise<{
      synced: boolean;
      notice_code?: string;
      subscription: {
        status: string;
        is_beta: boolean;
        base_plan_slug: string | null;
        access_mode?: string;
      } | null;
    }>;
  },
};
