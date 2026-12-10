import { decideCommercialMutation } from '../hubCommercialAccess.js';
import {
  deferredBillingStartForSubscription,
  trialExpiresAtIso,
} from '../hubSubscriptionService.js';
import {
  entitlementsForSoloPrimary,
  isSoloPrimaryModule,
  TRIAL_ESSENCIAL_MODULES,
  TRIAL_DURATION_DAYS,
} from '../hubPlanDefaults.js';
import {
  classifyMutatingRoute,
  CONTINUITY_WIRING_COMPLETE,
  isNewOperationBlockedUnderEnforce,
} from '../hubContinuityRoutes.js';
import type { ClinicHubSubscriptionRow } from '../hubSubscriptionService.js';

describe('MVP comercial — Solo / trial / continuidade', () => {
  it('Solo primary modules cobrem clínica, banho, hotel e leva e traz', () => {
    expect(isSoloPrimaryModule('clinic')).toBe(true);
    expect(isSoloPrimaryModule('pickup')).toBe(true);
    expect(entitlementsForSoloPrimary('clinic').enabled_modules).toEqual(['hub_core', 'clinic']);
    expect(entitlementsForSoloPrimary('grooming').enabled_modules).toContain('grooming');
    expect(entitlementsForSoloPrimary('boarding').disabled_operational_areas).not.toContain(
      'hotel_creche',
    );
    expect(entitlementsForSoloPrimary('pickup').disabled_operational_areas).not.toContain('leva_traz');
  });

  it('trial Essencial-equivalente: 4 módulos + 30 dias', () => {
    expect(TRIAL_DURATION_DAYS).toBe(30);
    expect(TRIAL_ESSENCIAL_MODULES.sort()).toEqual(
      ['boarding', 'clinic', 'grooming', 'hub_core'].sort(),
    );
    const exp = new Date(trialExpiresAtIso()).getTime();
    expect(exp).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);
  });

  it('contratação antecipada no trial agenda cobrança só após expiração', () => {
    const ends = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
    const sub = {
      status: 'trialing',
      access_grant_expires_at: ends,
    } as ClinicHubSubscriptionRow;
    expect(deferredBillingStartForSubscription(sub)).toBe(ends);
    expect(
      deferredBillingStartForSubscription({
        ...sub,
        status: 'active',
      } as ClinicHubSubscriptionRow),
    ).toBeNull();
  });

  it('continuidade: wiring completo; enforce off = fail-open; enforce on = deny new_op', () => {
    expect(CONTINUITY_WIRING_COMPLETE).toBe(true);
    const newOpReq = {
      method: 'POST',
      baseUrl: '/api/hub',
      path: '/encounters',
      route: { path: '/encounters' },
      originalUrl: '/api/hub/encounters',
      params: {},
      body: {},
    } as never;
    expect(classifyMutatingRoute(newOpReq)).toBe('new_operation');
    expect(isNewOperationBlockedUnderEnforce(newOpReq)).toBe(true);

    const prev = process.env.HUB_CONTINUITY_ENFORCE;
    delete process.env.HUB_CONTINUITY_ENFORCE;
    expect(
      decideCommercialMutation({
        accessMode: 'read_history',
        restriction: 'continuity_only',
        allowSoftLockWrite: true,
        hasContinuityBinding: false,
        enforceContinuity: process.env.HUB_CONTINUITY_ENFORCE === '1',
      }),
    ).toBe('allow');

    process.env.HUB_CONTINUITY_ENFORCE = '1';
    expect(
      decideCommercialMutation({
        accessMode: 'read_history',
        restriction: 'continuity_only',
        allowSoftLockWrite: true,
        hasContinuityBinding: false,
        enforceContinuity: true,
      }),
    ).toBe('deny_new_or_catalog');

    expect(
      decideCommercialMutation({
        accessMode: 'read_history',
        restriction: 'continuity_only',
        allowSoftLockWrite: true,
        hasContinuityBinding: true,
        enforceContinuity: true,
      }),
    ).toBe('check_continuity_entity');

    if (prev === undefined) delete process.env.HUB_CONTINUITY_ENFORCE;
    else process.env.HUB_CONTINUITY_ENFORCE = prev;
  });

  it('billing regularization nunca é new_operation', () => {
    expect(
      classifyMutatingRoute({
        method: 'POST',
        baseUrl: '/api/hub',
        path: '/subscription/checkout',
        route: { path: '/subscription/checkout' },
        originalUrl: '/api/hub/subscription/checkout',
        params: {},
        body: {},
      } as never),
    ).toBe('billing_regularization');
  });
});
