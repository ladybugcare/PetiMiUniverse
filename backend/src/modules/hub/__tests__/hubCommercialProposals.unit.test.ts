import {
  draftIntentQuoteSnapshot,
  draftProposalAcceptedSnapshot,
  draftContractedFromIntent,
} from '../hubContractSnapshot.js';
import { subscriptionStatusAfterProposalAccept } from '../hubCommercialProposals.js';
import {
  chargeAmountCents,
  chargeAmountCentsForSubscription,
  negotiatedCompositionForPlanSlug,
  overrideCentsForPlanSlug,
} from '../hubSubscriptionService.js';

describe('Propostas comerciais — contratação efetiva', () => {
  it('snapshot de aceite grava valor negociado e capacidade', () => {
    const draft = draftProposalAcceptedSnapshot({
      clinicId: 'c1',
      subscriptionId: 's1',
      planId: 'p1',
      planSlug: 'solo',
      planName: 'Essencial',
      amountCents: 9900,
      enabledModules: ['hub_core', 'clinic', 'grooming', 'boarding'],
      actorUserId: 'u1',
      reason: 'Aceite proposta',
      proposalId: 'prop1',
      accessGrantOrigin: 'founder_beta',
      maxUnits: 1,
      maxUsers: 7,
    });
    expect(draft.lifecycleRole).toBe('admin_grant');
    expect(draft.priceProvenance).toBe('admin_override');
    expect(draft.priceVerificationStatus).toBe('verified');
    expect(draft.amountCents).toBe(9900);
    expect(draft.maxUnits).toBe(1);
    expect(draft.maxUsers).toBe(7);
    expect(draft.revenueEligible).toBe(false);
    expect(draft.specialConditions.proposal_id).toBe('prop1');
  });

  it('override negociado é o valor cobrado no checkout', () => {
    expect(chargeAmountCents(14900, 9900)).toBe(9900);
    expect(chargeAmountCents(14900, 0)).toBe(0);
  });

  it('override de proposta só vale para o plano negociado', () => {
    const sub = {
      status: 'pending_payment' as const,
      current_period_end: null as string | null,
      override_monthly_cents: 9900,
      access_grant_conditions: {
        accepted_proposal_id: 'p1',
        negotiated_plan_slug: 'solo',
      },
      hub_platform_plans: { slug: 'solo', name: 'Essencial', max_units: 1, max_users: 5 },
    };
    expect(overrideCentsForPlanSlug('solo', sub)).toBe(9900);
    expect(overrideCentsForPlanSlug('growth', sub)).toBeNull();
    expect(chargeAmountCentsForSubscription('solo', 14900, sub)).toBe(9900);
    expect(chargeAmountCentsForSubscription('growth', 29700, sub)).toBe(29700);
  });

  it('aceite após cancelamento sem receita reabre pending_payment', () => {
    expect(
      subscriptionStatusAfterProposalAccept({
        status: 'canceled',
        current_period_end: null,
        access_grant_conditions: { accepted_proposal_id: 'p1' },
      }),
    ).toEqual({
      status: 'pending_payment',
      clearCanceledAt: true,
    });
    expect(subscriptionStatusAfterProposalAccept({ status: 'trialing' })).toEqual({});
    expect(subscriptionStatusAfterProposalAccept({ status: 'beta' })).toEqual({});
    expect(subscriptionStatusAfterProposalAccept({ status: 'pending_payment' })).toEqual({});
  });

  it('aceite não reabre cancelamento voluntário com vigência paga', () => {
    expect(
      subscriptionStatusAfterProposalAccept({
        status: 'canceled',
        current_period_end: new Date(Date.now() + 86400000).toISOString(),
        access_grant_conditions: {
          accepted_proposal_id: 'p1',
          cancel_requested_at: new Date().toISOString(),
          revenue_started: true,
        },
      }),
    ).toEqual({});
  });

  it('composição negociada só aplica no plan_slug aceito (7 usuários, módulos)', () => {
    const sub = {
      status: 'active' as const,
      current_period_end: new Date(Date.now() + 86400000).toISOString(),
      is_beta: true,
      access_grant_origin: 'founder_beta' as const,
      enabled_modules: ['hub_core', 'clinic', 'grooming', 'boarding'],
      access_grant_conditions: {
        accepted_proposal_id: 'prop-1',
        negotiated_plan_slug: 'solo',
        negotiated_plan_cents: 9900,
        capacity_max_users: 7,
        capacity_max_units: 1,
        benefits_locked_to_proposal: true,
      },
    };
    const forSolo = negotiatedCompositionForPlanSlug('solo', sub);
    expect(forSolo.applies).toBe(true);
    expect(forSolo.maxUsers).toBe(7);
    expect(forSolo.maxUnits).toBe(1);
    expect(forSolo.enabledModules).toEqual(['hub_core', 'clinic', 'grooming', 'boarding']);
    expect(forSolo.preserveFounder).toBe(true);
    expect(negotiatedCompositionForPlanSlug('growth', sub).applies).toBe(false);
  });

  it('intent_quote e contracted preservam capacidade e origem da proposta', () => {
    const quote = draftIntentQuoteSnapshot({
      clinicId: 'c1',
      subscriptionId: 's1',
      planId: 'p1',
      planSlug: 'solo',
      planName: 'Essencial',
      amountCents: 9900,
      enabledModules: ['hub_core', 'clinic', 'grooming', 'boarding'],
      checkoutIntentId: 'intent-1',
      overrideMonthlyCents: 9900,
      maxUsers: 7,
      maxUnits: 1,
      catalogHintCents: 14900,
      specialConditions: {
        source: 'commercial_proposal',
        proposal_id: 'prop-1',
        capacity_max_users: 7,
      },
      accessGrantOrigin: 'founder_beta',
    });
    expect(quote.maxUsers).toBe(7);
    expect(quote.maxUnits).toBe(1);
    expect(quote.accessGrantOrigin).toBe('founder_beta');
    expect(quote.specialConditions.proposal_id).toBe('prop-1');

    const contracted = draftContractedFromIntent({
      quote,
      mpPreapprovalId: 'pre-1',
      previousSnapshotId: 'q1',
    });
    expect(contracted.maxUsers).toBe(7);
    expect(contracted.enabledModules).toContain('grooming');
    expect(contracted.accessGrantOrigin).toBe('founder_beta');
    expect(contracted.amountCents).toBe(9900);
  });
});
