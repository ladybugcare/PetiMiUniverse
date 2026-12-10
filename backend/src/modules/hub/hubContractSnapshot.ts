/**
 * Fase 1E — snapshot contratual imutável + procedência de preço + ciclo de vida.
 * Catálogo = oferta. Snapshot quote ≠ direitos. Só current_contract_snapshot_id é vigente.
 */
import { supabaseAdmin } from '../../config/supabase.js';
import { LAUNCH_PAID_CATALOG } from './hubPlanDefaults.js';
import type { HubAccessGrantOrigin } from './hubCommercialAccess.js';

export type ContractSnapshotSource = 'checkout_intent' | 'admin_grant' | 'backfill' | 'legacy_review';

export type SnapshotLifecycleRole = 'intent_quote' | 'contracted' | 'admin_grant' | 'backfill';

export type PriceProvenance =
  | 'admin_override'
  | 'benefit_non_revenue'
  | 'provider_confirmed'
  | 'verified_manual'
  | 'catalog_inferred_unverified'
  | 'unknown_needs_review';

export type PriceVerificationStatus = 'unverified' | 'verified' | 'rejected' | 'not_applicable';

export type ContractSnapshotDraft = {
  clinicId: string;
  subscriptionId: string | null;
  planId: string | null;
  planSlug: string | null;
  planName: string | null;
  amountCents: number | null;
  priceProvenance: PriceProvenance;
  priceVerificationStatus: PriceVerificationStatus;
  catalogHintCents: number | null;
  currency: 'BRL';
  billingPeriod: 'month';
  enabledModules: string[];
  planConfig: Record<string, unknown> | null;
  maxUnits: number | null;
  maxUsers: number | null;
  specialConditions: Record<string, unknown>;
  accessGrantOrigin: HubAccessGrantOrigin | 'legacy_review' | null;
  revenueEligible: boolean;
  checkoutIntentId: string | null;
  mpPreapprovalId: string | null;
  previousSnapshotId?: string | null;
  lifecycleRole: SnapshotLifecycleRole;
  source: ContractSnapshotSource;
  legacyReview: boolean;
};

export class CatalogPriceDivergenceError extends Error {
  readonly code = 'CATALOG_PRICE_DIVERGENCE';
  constructor(message: string) {
    super(message);
    this.name = 'CatalogPriceDivergenceError';
  }
}

export function assertQuotedPriceMatchesLaunchCatalog(
  slug: string,
  dbCents: number | null | undefined,
): void {
  const canonical = LAUNCH_PAID_CATALOG.find((p) => p.slug === slug);
  if (!canonical || dbCents == null) return;
  if (dbCents !== canonical.monthly_price_cents) {
    throw new CatalogPriceDivergenceError(
      `Divergência de preço do plano ${slug}: banco=${dbCents} catálogo=${canonical.monthly_price_cents}. Checkout bloqueado.`,
    );
  }
}

export function appendAccessOriginHistory(
  previous: Record<string, unknown> | null | undefined,
  entry: { origin: string | null; reason?: string | null; at: string },
): Record<string, unknown> {
  const prior = Array.isArray(previous?.origin_history) ? previous!.origin_history : [];
  return {
    ...(previous || {}),
    origin_history: [...prior, entry].slice(-30),
  };
}

/** Snapshot mais recente ≠ vigente. Só lifecycle contracted + ponteiro na assinatura. */
export function snapshotGrantsCommercialRights(input: {
  lifecycleRole: SnapshotLifecycleRole;
  isCurrentOnSubscription: boolean;
}): boolean {
  return input.lifecycleRole === 'contracted' && input.isCurrentOnSubscription;
}

export function abandonedIntentCreatesMrr(lifecycleRole: SnapshotLifecycleRole): boolean {
  return lifecycleRole === 'intent_quote';
}

/**
 * Backfill: catálogo nunca vira amount_cents contratado.
 * Override → admin_override; Fundador → benefit; resto → unknown_needs_review.
 */
export function draftBackfillSnapshot(input: {
  clinicId: string;
  subscriptionId: string;
  isBeta: boolean;
  status: string;
  accessGrantOrigin: string | null;
  overrideMonthlyCents: number | null;
  planMonthlyCents: number | null;
  planId: string | null;
  planSlug: string | null;
  planName: string | null;
  enabledModules: string[];
  maxUnits: number | null;
  maxUsers: number | null;
  planConfig: Record<string, unknown> | null;
  mpPreapprovalId: string | null;
  betaNotes: string | null;
}): ContractSnapshotDraft {
  const origin = (input.accessGrantOrigin ||
    (input.isBeta || input.status === 'beta' ? 'founder_beta' : null)) as
    | HubAccessGrantOrigin
    | null;
  const founder = origin === 'founder_beta' || input.isBeta;

  let amount: number | null = null;
  let provenance: PriceProvenance = 'unknown_needs_review';
  let verification: PriceVerificationStatus = 'unverified';
  let legacyReview = true;
  let source: ContractSnapshotSource = 'legacy_review';

  if (input.overrideMonthlyCents != null) {
    amount = input.overrideMonthlyCents;
    provenance = 'admin_override';
    verification = 'verified';
    legacyReview = false;
    source = 'backfill';
  } else if (founder) {
    amount = null;
    provenance = 'benefit_non_revenue';
    verification = 'not_applicable';
    legacyReview = false;
    source = 'backfill';
  }

  return {
    clinicId: input.clinicId,
    subscriptionId: input.subscriptionId,
    planId: input.planId,
    planSlug: input.planSlug,
    planName: input.planName,
    amountCents: amount,
    priceProvenance: provenance,
    priceVerificationStatus: verification,
    catalogHintCents: input.planMonthlyCents,
    currency: 'BRL',
    billingPeriod: 'month',
    enabledModules: input.enabledModules,
    planConfig: input.planConfig,
    maxUnits: founder ? null : input.maxUnits,
    maxUsers: founder ? null : input.maxUsers,
    specialConditions: {
      is_beta: input.isBeta,
      override_monthly_cents: input.overrideMonthlyCents,
      beta_notes: input.betaNotes,
      limits_enforced: !founder,
      status_at_backfill: input.status,
      catalog_hint_not_contract: true,
      has_mp_preapproval: Boolean(input.mpPreapprovalId),
    },
    accessGrantOrigin: origin ?? (legacyReview ? 'legacy_review' : null),
    revenueEligible: false,
    checkoutIntentId: null,
    mpPreapprovalId: input.mpPreapprovalId,
    lifecycleRole: 'backfill',
    source,
    legacyReview,
  };
}

export function draftIntentQuoteSnapshot(input: {
  clinicId: string;
  subscriptionId: string;
  planId: string;
  planSlug: string;
  planName: string;
  amountCents: number;
  enabledModules: string[];
  checkoutIntentId: string;
  overrideMonthlyCents: number | null;
  /** Capacidade negociada (proposta aceita); null = catálogo / sem limite explícito. */
  maxUnits?: number | null;
  maxUsers?: number | null;
  catalogHintCents?: number | null;
  specialConditions?: Record<string, unknown>;
  accessGrantOrigin?: HubAccessGrantOrigin | null;
}): ContractSnapshotDraft {
  const fromOverride = input.overrideMonthlyCents != null;
  return {
    clinicId: input.clinicId,
    subscriptionId: input.subscriptionId,
    planId: input.planId,
    planSlug: input.planSlug,
    planName: input.planName,
    amountCents: input.amountCents,
    priceProvenance: fromOverride ? 'admin_override' : 'catalog_inferred_unverified',
    priceVerificationStatus: fromOverride ? 'verified' : 'unverified',
    catalogHintCents:
      input.catalogHintCents != null ? input.catalogHintCents : input.amountCents,
    currency: 'BRL',
    billingPeriod: 'month',
    enabledModules: input.enabledModules,
    planConfig: null,
    maxUnits: input.maxUnits ?? null,
    maxUsers: input.maxUsers ?? null,
    specialConditions: {
      captured_from: 'checkout_intent',
      catalog_reread: false,
      pending_activation: true,
      ...(input.specialConditions || {}),
    },
    accessGrantOrigin: input.accessGrantOrigin ?? 'paid_contract',
    revenueEligible: false,
    checkoutIntentId: input.checkoutIntentId,
    mpPreapprovalId: null,
    lifecycleRole: 'intent_quote',
    source: 'checkout_intent',
    legacyReview: false,
  };
}

/** Aceite de proposta comercial: composição vigente sem cobrança MP automática. */
export function draftProposalAcceptedSnapshot(input: {
  clinicId: string;
  subscriptionId: string;
  planId: string;
  planSlug: string;
  planName: string;
  amountCents: number;
  enabledModules: string[];
  actorUserId: string;
  reason: string;
  proposalId: string;
  accessGrantOrigin?: HubAccessGrantOrigin | null;
  maxUnits?: number | null;
  maxUsers?: number | null;
  catalogHintCents?: number | null;
  specialConditions?: Record<string, unknown>;
}): ContractSnapshotDraft {
  return {
    clinicId: input.clinicId,
    subscriptionId: input.subscriptionId,
    planId: input.planId,
    planSlug: input.planSlug,
    planName: input.planName,
    amountCents: input.amountCents,
    priceProvenance: 'admin_override',
    priceVerificationStatus: 'verified',
    catalogHintCents: input.catalogHintCents ?? null,
    currency: 'BRL',
    billingPeriod: 'month',
    enabledModules: input.enabledModules,
    planConfig: null,
    maxUnits: input.maxUnits ?? null,
    maxUsers: input.maxUsers ?? null,
    specialConditions: {
      source: 'commercial_proposal',
      proposal_id: input.proposalId,
      reason: input.reason.slice(0, 500),
      actor_user_id: input.actorUserId,
      revenue_started: false,
      capacity_max_users: input.maxUsers ?? null,
      capacity_max_units: input.maxUnits ?? null,
      ...(input.specialConditions || {}),
    },
    accessGrantOrigin: input.accessGrantOrigin ?? 'special_contract',
    revenueEligible: false,
    checkoutIntentId: null,
    mpPreapprovalId: null,
    lifecycleRole: 'admin_grant',
    source: 'admin_grant',
    legacyReview: false,
  };
}

/** Ativação: nova linha contracted (append-only), não UPDATE do quote. */
export function draftContractedFromIntent(input: {
  quote: ContractSnapshotDraft;
  mpPreapprovalId: string;
  previousSnapshotId: string;
}): ContractSnapshotDraft {
  return {
    ...input.quote,
    lifecycleRole: 'contracted',
    mpPreapprovalId: input.mpPreapprovalId,
    previousSnapshotId: input.previousSnapshotId,
    revenueEligible: true,
    priceProvenance:
      input.quote.priceProvenance === 'admin_override'
        ? 'admin_override'
        : 'provider_confirmed',
    priceVerificationStatus: 'verified',
    specialConditions: {
      ...input.quote.specialConditions,
      pending_activation: false,
      activated_from_intent: true,
    },
  };
}

export async function insertContractSnapshot(draft: ContractSnapshotDraft): Promise<string | null> {
  const { data: last } = await supabaseAdmin
    .from('hub_platform_contract_snapshots')
    .select('version')
    .eq('clinic_id', draft.clinicId)
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle();
  const version = Number(last?.version || 0) + 1;
  const { data, error } = await supabaseAdmin
    .from('hub_platform_contract_snapshots')
    .insert({
      clinic_id: draft.clinicId,
      subscription_id: draft.subscriptionId,
      version,
      lifecycle_role: draft.lifecycleRole,
      plan_id: draft.planId,
      plan_slug: draft.planSlug,
      plan_name: draft.planName,
      amount_cents: draft.amountCents,
      price_provenance: draft.priceProvenance,
      price_verification_status: draft.priceVerificationStatus,
      catalog_hint_cents: draft.catalogHintCents,
      currency: draft.currency,
      billing_period: draft.billingPeriod,
      enabled_modules: draft.enabledModules,
      plan_config: draft.planConfig || {},
      max_units: draft.maxUnits,
      max_users: draft.maxUsers,
      special_conditions: draft.specialConditions,
      access_grant_origin: draft.accessGrantOrigin,
      revenue_eligible: draft.revenueEligible,
      checkout_intent_id: draft.checkoutIntentId,
      mp_preapproval_id: draft.mpPreapprovalId,
      previous_snapshot_id: draft.previousSnapshotId ?? null,
      source: draft.source,
      legacy_review: draft.legacyReview,
    })
    .select('id')
    .maybeSingle();
  if (error) {
    if (String(error.message || '').includes('hub_platform_contract_snapshots')) return null;
    console.warn('[hub-contract] insert snapshot', error.message);
    return null;
  }
  return data?.id ? String(data.id) : null;
}

export function workerMayCommitEffects(input: {
  claimedGeneration: number;
  currentGeneration: number;
  sameOwner: boolean;
  leaseExpired: boolean;
}): boolean {
  return (
    input.sameOwner &&
    input.claimedGeneration > 0 &&
    input.claimedGeneration === input.currentGeneration &&
    !input.leaseExpired
  );
}

/** Modelo de teste: lease que expira entre check e write deve falhar no RPC atômico. */
export function simulateLeaseRace(input: {
  checkedOk: boolean;
  leaseValidAtWrite: boolean;
}): 'would_corrupt_without_rpc' | 'safe_with_atomic_rpc' {
  if (input.checkedOk && !input.leaseValidAtWrite) return 'would_corrupt_without_rpc';
  return 'safe_with_atomic_rpc';
}
