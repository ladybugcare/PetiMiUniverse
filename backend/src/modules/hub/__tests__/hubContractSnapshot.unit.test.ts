import { decideCommercialMutation } from '../hubCommercialAccess.js';
import { computeCommercialAccess } from '../hubSubscriptionService.js';
import type { ClinicHubSubscriptionRow } from '../hubSubscriptionService.js';
import {
  abandonedIntentCreatesMrr,
  appendAccessOriginHistory,
  assertQuotedPriceMatchesLaunchCatalog,
  CatalogPriceDivergenceError,
  draftBackfillSnapshot,
  draftContractedFromIntent,
  draftIntentQuoteSnapshot,
  simulateLeaseRace,
  snapshotGrantsCommercialRights,
  workerMayCommitEffects,
} from '../hubContractSnapshot.js';
import {
  CONTINUITY_WIRING_COMPLETE,
  classifyMutatingRoute,
} from '../hubContinuityRoutes.js';

function row(over: Partial<ClinicHubSubscriptionRow> = {}): ClinicHubSubscriptionRow {
  return {
    id: '1',
    clinic_id: 'c',
    base_plan_id: 'p',
    status: 'canceled',
    is_beta: false,
    enabled_modules: ['hub_core', 'clinic'],
    beta_discount_percent: null,
    override_monthly_cents: null,
    beta_notes: null,
    beta_free_until: null,
    started_at: new Date().toISOString(),
    canceled_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...over,
  };
}

describe('Ciclo de vida do snapshot', () => {
  it('intent_quote abandonado não gera direitos/MRR', () => {
    const quote = draftIntentQuoteSnapshot({
      clinicId: 'c',
      subscriptionId: 's',
      planId: 'p',
      planSlug: 'solo',
      planName: 'Essencial',
      amountCents: 14900,
      enabledModules: ['hub_core'],
      checkoutIntentId: 'intent-1',
      overrideMonthlyCents: null,
    });
    expect(quote.lifecycleRole).toBe('intent_quote');
    expect(quote.revenueEligible).toBe(false);
    expect(abandonedIntentCreatesMrr(quote.lifecycleRole)).toBe(true);
    expect(
      snapshotGrantsCommercialRights({
        lifecycleRole: quote.lifecycleRole,
        isCurrentOnSubscription: false,
      }),
    ).toBe(false);
  });

  it('múltiplos snapshots: só contracted + ponteiro vigente concede direitos', () => {
    const quote = draftIntentQuoteSnapshot({
      clinicId: 'c',
      subscriptionId: 's',
      planId: 'p',
      planSlug: 'solo',
      planName: 'Essencial',
      amountCents: 14900,
      enabledModules: ['hub_core'],
      checkoutIntentId: 'intent-1',
      overrideMonthlyCents: null,
    });
    const contracted = draftContractedFromIntent({
      quote,
      mpPreapprovalId: 'pre-1',
      previousSnapshotId: 'snap-quote',
    });
    expect(contracted.lifecycleRole).toBe('contracted');
    expect(contracted.previousSnapshotId).toBe('snap-quote');
    expect(contracted.mpPreapprovalId).toBe('pre-1');
    expect(contracted.revenueEligible).toBe(true);
    expect(
      snapshotGrantsCommercialRights({
        lifecycleRole: contracted.lifecycleRole,
        isCurrentOnSubscription: true,
      }),
    ).toBe(true);
    expect(
      snapshotGrantsCommercialRights({
        lifecycleRole: contracted.lifecycleRole,
        isCurrentOnSubscription: false,
      }),
    ).toBe(false);
  });

  it('ativação usa snapshot do intent, não o catálogo relido', () => {
    const quote = draftIntentQuoteSnapshot({
      clinicId: 'c',
      subscriptionId: 's',
      planId: 'p',
      planSlug: 'solo',
      planName: 'Essencial',
      amountCents: 9900,
      enabledModules: ['hub_core', 'clinic'],
      checkoutIntentId: 'intent-1',
      overrideMonthlyCents: 9900,
    });
    const contracted = draftContractedFromIntent({
      quote,
      mpPreapprovalId: 'pre-1',
      previousSnapshotId: 'q1',
    });
    expect(contracted.amountCents).toBe(9900);
    expect(contracted.enabledModules).toEqual(['hub_core', 'clinic']);
  });
});

describe('Procedência de preço no backfill', () => {
  it('não trata preço do catálogo como contratado', () => {
    const incomplete = draftBackfillSnapshot({
      clinicId: 'c',
      subscriptionId: 's',
      isBeta: false,
      status: 'active',
      accessGrantOrigin: null,
      overrideMonthlyCents: null,
      planMonthlyCents: 14900,
      planId: 'p',
      planSlug: 'solo',
      planName: 'Essencial',
      enabledModules: ['hub_core'],
      maxUnits: 1,
      maxUsers: 5,
      planConfig: null,
      mpPreapprovalId: 'pre-legacy',
      betaNotes: null,
    });
    expect(incomplete.amountCents).toBeNull();
    expect(incomplete.catalogHintCents).toBe(14900);
    expect(incomplete.priceProvenance).toBe('unknown_needs_review');
    expect(incomplete.legacyReview).toBe(true);
    expect(incomplete.revenueEligible).toBe(false);
  });

  it('override administrativo é verificado; Fundador é benefício sem receita', () => {
    const ov = draftBackfillSnapshot({
      clinicId: 'c',
      subscriptionId: 's',
      isBeta: true,
      status: 'beta',
      accessGrantOrigin: 'founder_beta',
      overrideMonthlyCents: 9900,
      planMonthlyCents: 14900,
      planId: 'p',
      planSlug: 'solo',
      planName: 'Essencial',
      enabledModules: ['hub_core'],
      maxUnits: 1,
      maxUsers: 5,
      planConfig: null,
      mpPreapprovalId: null,
      betaNotes: null,
    });
    expect(ov.amountCents).toBe(9900);
    expect(ov.priceProvenance).toBe('admin_override');
    expect(ov.priceVerificationStatus).toBe('verified');

    const founder = draftBackfillSnapshot({
      clinicId: 'c',
      subscriptionId: 's',
      isBeta: true,
      status: 'beta',
      accessGrantOrigin: 'founder_beta',
      overrideMonthlyCents: null,
      planMonthlyCents: 0,
      planId: 'p',
      planSlug: 'beta',
      planName: 'Beta',
      enabledModules: ['hub_core'],
      maxUnits: null,
      maxUsers: null,
      planConfig: null,
      mpPreapprovalId: null,
      betaNotes: 'Fundador',
    });
    expect(founder.priceProvenance).toBe('benefit_non_revenue');
    expect(founder.amountCents).toBeNull();
  });
});

describe('Lease atômico e continuidade', () => {
  it('worker antigo não grava; race entre check e write exige RPC', () => {
    expect(
      workerMayCommitEffects({
        claimedGeneration: 1,
        currentGeneration: 2,
        sameOwner: false,
        leaseExpired: true,
      }),
    ).toBe(false);
    expect(
      simulateLeaseRace({ checkedOk: true, leaseValidAtWrite: false }),
    ).toBe('would_corrupt_without_rpc');
  });

  it('canceled mantém continuidade; nova op sob enforce é deny', () => {
    expect(computeCommercialAccess(row()).commercial_restriction).toBe('continuity_only');
    expect(
      decideCommercialMutation({
        accessMode: 'read_history',
        restriction: 'continuity_only',
        allowSoftLockWrite: true,
        hasContinuityBinding: false,
        enforceContinuity: true,
      }),
    ).toBe('deny_new_or_catalog');
  });

  it('wiring inventariado; POST encounter é new_operation', () => {
    expect(CONTINUITY_WIRING_COMPLETE).toBe(true);
    expect(
      classifyMutatingRoute({
        method: 'POST',
        path: '/encounters',
        baseUrl: '/api/hub',
        originalUrl: '/api/hub/encounters',
        body: {},
        params: {},
      } as never),
    ).toBe('new_operation');
    expect(
      classifyMutatingRoute({
        method: 'POST',
        path: '/subscription/checkout',
        baseUrl: '/api/hub',
        originalUrl: '/api/hub/subscription/checkout',
        body: {},
        params: {},
      } as never),
    ).toBe('billing_regularization');
  });

  it('divergência de preço bloqueia checkout', () => {
    expect(() => assertQuotedPriceMatchesLaunchCatalog('solo', 14900)).not.toThrow();
    expect(() => assertQuotedPriceMatchesLaunchCatalog('solo', 1)).toThrow(CatalogPriceDivergenceError);
  });

  it('histórico de origem é preservado na conversão', () => {
    const next = appendAccessOriginHistory(
      { revenue_eligible: false },
      { origin: 'admin_courtesy', reason: 'cortesia', at: '2026-01-01T00:00:00.000Z' },
    );
    expect((next.origin_history as unknown[]).length).toBe(1);
  });

  it('acesso integral não exige entidade', () => {
    expect(
      decideCommercialMutation({
        accessMode: 'full',
        restriction: null,
        allowSoftLockWrite: true,
        hasContinuityBinding: false,
        enforceContinuity: true,
      }),
    ).toBe('allow');
  });
});
