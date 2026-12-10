import { describe, expect, it } from 'vitest';
import {
  classifyProposalLifecycle,
  listProposalsByLifecycle,
  proposalBenefitsStillContractual,
} from '../hubCommercialProposals.js';
import {
  negotiatedCompositionForPlanSlug,
  overrideCentsForPlanSlug,
} from '../hubSubscriptionService.js';

describe('proposal lifecycle', () => {
  const future = new Date(Date.now() + 20 * 86400000).toISOString();
  const past = new Date(Date.now() - 86400000).toISOString();

  it('sent = available; accepted no contrato vigente = applied', () => {
    expect(
      classifyProposalLifecycle(
        { id: 'p1', status: 'sent' },
        { status: 'active', current_period_end: future },
      ),
    ).toBe('available');

    expect(
      classifyProposalLifecycle(
        { id: 'p1', status: 'accepted' },
        {
          status: 'canceled',
          current_period_end: future,
          access_grant_conditions: { accepted_proposal_id: 'p1' },
        },
      ),
    ).toBe('applied');
  });

  it('accepted após vigência ou sem vínculo = history', () => {
    expect(
      classifyProposalLifecycle(
        { id: 'p1', status: 'accepted' },
        {
          status: 'canceled',
          current_period_end: past,
          access_grant_conditions: { accepted_proposal_id: 'p1' },
        },
      ),
    ).toBe('history');

    expect(
      classifyProposalLifecycle(
        { id: 'p-old', status: 'accepted' },
        {
          status: 'active',
          current_period_end: future,
          access_grant_conditions: { accepted_proposal_id: 'p-new' },
        },
      ),
    ).toBe('history');
  });

  it('não reutiliza override/composição após vigência encerrada', () => {
    const ended = {
      status: 'canceled' as const,
      current_period_end: past,
      override_monthly_cents: 9900,
      access_grant_conditions: {
        accepted_proposal_id: 'p1',
        negotiated_plan_slug: 'solo',
        capacity_max_users: 7,
        founder_program_member: true,
      },
      enabled_modules: ['hub_core', 'clinic'],
      is_beta: false,
      access_grant_origin: 'special_contract' as const,
      hub_platform_plans: { slug: 'solo', name: 'Essencial', max_units: 1, max_users: 5 },
    };
    expect(overrideCentsForPlanSlug('solo', ended)).toBeNull();
    expect(negotiatedCompositionForPlanSlug('solo', ended).applies).toBe(false);
    // Fundador permanece reconhecível mesmo sem composição negociada ativa.
    expect(negotiatedCompositionForPlanSlug('solo', ended).preserveFounder).toBe(true);
  });

  it('mantém override durante em encerramento', () => {
    const closing = {
      status: 'canceled' as const,
      current_period_end: future,
      override_monthly_cents: 9900,
      access_grant_conditions: {
        accepted_proposal_id: 'p1',
        negotiated_plan_slug: 'solo',
      },
      hub_platform_plans: { slug: 'solo', name: 'Essencial', max_units: 1, max_users: 5 },
    };
    expect(proposalBenefitsStillContractual(closing)).toBe(true);
    expect(overrideCentsForPlanSlug('solo', closing)).toBe(9900);
  });

  it('separa buckets e omite draft', () => {
    const buckets = listProposalsByLifecycle(
      [
        {
          id: 'a',
          clinic_id: 'c',
          version: 1,
          status: 'sent',
          title: 'Nova',
          notes: null,
          created_by_user_id: null,
          sent_at: future,
          expires_at: null,
          accepted_at: null,
          accepted_by_user_id: null,
          financial_authorization_at: null,
          resulting_snapshot_id: null,
        },
        {
          id: 'b',
          clinic_id: 'c',
          version: 2,
          status: 'accepted',
          title: 'Usada',
          notes: null,
          created_by_user_id: null,
          sent_at: past,
          expires_at: null,
          accepted_at: past,
          accepted_by_user_id: null,
          financial_authorization_at: null,
          resulting_snapshot_id: null,
        },
        {
          id: 'd',
          clinic_id: 'c',
          version: 3,
          status: 'draft',
          title: 'Rascunho',
          notes: null,
          created_by_user_id: null,
          sent_at: null,
          expires_at: null,
          accepted_at: null,
          accepted_by_user_id: null,
          financial_authorization_at: null,
          resulting_snapshot_id: null,
        },
      ],
      {
        status: 'canceled',
        current_period_end: future,
        access_grant_conditions: { accepted_proposal_id: 'b' },
      },
    );
    expect(buckets.available.map((p) => p.id)).toEqual(['a']);
    expect(buckets.applied.map((p) => p.id)).toEqual(['b']);
    expect(buckets.all.some((p) => p.id === 'd')).toBe(false);
  });
});
