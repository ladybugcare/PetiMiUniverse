import { deriveRecebeProductStatus, type RecebeAddonGrant } from '../recebeEntitlements.js';

function grant(partial: Partial<RecebeAddonGrant>): RecebeAddonGrant {
  return {
    id: 'g1',
    clinic_id: 'c1',
    module_slug: 'recebe',
    status: 'active',
    source: 'founder_comp',
    starts_at: new Date(Date.now() - 3600_000).toISOString(),
    ends_at: null,
    reason: null,
    notes: null,
    activated_at: new Date().toISOString(),
    suspended_at: null,
    canceled_at: null,
    ...partial,
  };
}

describe('deriveRecebeProductStatus', () => {
  it('unavailable sem flag', () => {
    expect(
      deriveRecebeProductStatus({
        grant: grant({}),
        configStatus: 'ready',
        featureEnabled: false,
      }),
    ).toBe('unavailable');
  });

  it('active_configured', () => {
    expect(
      deriveRecebeProductStatus({
        grant: grant({}),
        configStatus: 'ready',
        featureEnabled: true,
      }),
    ).toBe('active_configured');
  });

  it('suspended', () => {
    expect(
      deriveRecebeProductStatus({
        grant: grant({ status: 'suspended' }),
        configStatus: 'ready',
        featureEnabled: true,
      }),
    ).toBe('suspended');
  });

  it('awaiting config', () => {
    expect(
      deriveRecebeProductStatus({
        grant: grant({}),
        configStatus: 'incomplete',
        featureEnabled: true,
      }),
    ).toBe('active_awaiting_config');
  });
});
