import { PlanEntitlementError } from '../../../utils/errors.js';
import { assertAccessAllowsMutation } from '../hubEntitlements.js';
import type { HubEntitlementSnapshot } from '../hubSubscriptionService.js';

describe('Fase 1D — continuidade vs bloqueio global', () => {
  const suspendedSnap: HubEntitlementSnapshot = {
    status: 'suspended',
    is_beta: false,
    base_plan_slug: 'solo',
    enabled_modules: ['hub_core', 'clinic'],
    disabled_operational_areas: [],
    max_units: 1,
    max_users: 5,
    access_mode: 'soft_lock',
    commercial_restriction: 'continuity_only',
  };

  it('suspended em soft_lock permite mutação com allowSoftLockWrite (não é write-block global)', () => {
    expect(() =>
      assertAccessAllowsMutation(suspendedSnap, { allowSoftLockWrite: true }),
    ).not.toThrow();
  });

  it('suspended sem allowSoftLockWrite bloqueia catálogo/capacidade', () => {
    expect(() => assertAccessAllowsMutation(suspendedSnap, { allowSoftLockWrite: false })).toThrow(
      PlanEntitlementError,
    );
  });

  it('read_history continua bloqueando mutação mesmo com soft write', () => {
    expect(() =>
      assertAccessAllowsMutation(
        { ...suspendedSnap, access_mode: 'read_history', status: 'canceled' },
        { allowSoftLockWrite: true },
      ),
    ).toThrow(PlanEntitlementError);
  });
});
