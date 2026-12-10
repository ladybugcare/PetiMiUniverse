import { describe, expect, it } from 'vitest';
import { computeAccessModeFromCommercialState } from '../hubCommercialAccess.js';
import { subscriptionUserFacingNotice } from '../hubCommercialAccess.js';
import { subscriptionStatusAfterProposalAccept } from '../hubCommercialProposals.js';

describe('cancelamento voluntário — ciclo de vida', () => {
  it('mantém acesso full até current_period_end sem graça de inadimplência', () => {
    const end = new Date(Date.now() + 5 * 86400000).toISOString();
    const mode = computeAccessModeFromCommercialState({
      status: 'canceled',
      is_beta: false,
      access_grant_origin: 'special_contract',
      access_grant_expires_at: null,
      current_period_end: end,
      updated_at: new Date().toISOString(),
      pastDueGraceDays: 7,
    });
    expect(mode.access_mode).toBe('full');
    expect(mode.commercial_restriction).toBeNull();
  });

  it('após vigência paga aplica continuidade/histórico', () => {
    const end = new Date(Date.now() - 86400000).toISOString();
    const mode = computeAccessModeFromCommercialState({
      status: 'canceled',
      is_beta: false,
      access_grant_origin: 'paid_contract',
      access_grant_expires_at: null,
      current_period_end: end,
      updated_at: new Date().toISOString(),
      pastDueGraceDays: 7,
    });
    expect(mode.access_mode).toBe('read_history');
    expect(mode.commercial_restriction).toBe('continuity_only');
  });

  it('aviso de encerramento distingue vigência restante', () => {
    const closing = subscriptionUserFacingNotice({
      status: 'canceled',
      access_mode: 'full',
      current_period_end: new Date(Date.now() + 86400000).toISOString(),
      renewal_disabled: true,
    });
    expect(closing?.code).toBe('cancel_at_period_end');
    expect(closing?.message.toLowerCase()).toContain('encerramento');

    const ended = subscriptionUserFacingNotice({
      status: 'canceled',
      access_mode: 'read_history',
      current_period_end: new Date(Date.now() - 86400000).toISOString(),
    });
    expect(ended?.code).toBe('canceled');
  });

  it('não trata cancelamento pago como primeiro pagamento pendente', () => {
    const revive = subscriptionStatusAfterProposalAccept({
      status: 'canceled',
      current_period_end: new Date(Date.now() + 10 * 86400000).toISOString(),
      access_grant_conditions: {
        cancel_requested_at: new Date().toISOString(),
        revenue_started: true,
        accepted_proposal_id: 'prop',
      },
    });
    expect(revive).toEqual({});
  });
});
