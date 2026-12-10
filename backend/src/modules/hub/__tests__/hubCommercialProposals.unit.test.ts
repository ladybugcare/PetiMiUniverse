import { draftProposalAcceptedSnapshot } from '../hubContractSnapshot.js';
import {
  chargeAmountCents,
  chargeAmountCentsForSubscription,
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
});
