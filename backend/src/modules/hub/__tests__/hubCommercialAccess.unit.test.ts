import {
  computeAccessModeFromCommercialState,
  isNonRevenueAccessGrant,
  resolveAccessGrantOrigin,
} from '../hubCommercialAccess.js';
import { computeAccessMode, computeCommercialAccess } from '../hubSubscriptionService.js';
import type { ClinicHubSubscriptionRow } from '../hubSubscriptionService.js';
import { shouldApplyRemotePreapprovalStatus } from '../hubPlatformBillingProcessor.js';

function base(over: Partial<ClinicHubSubscriptionRow> = {}): ClinicHubSubscriptionRow {
  return {
    id: '1',
    clinic_id: 'c',
    base_plan_id: 'p',
    status: 'beta',
    is_beta: true,
    enabled_modules: ['hub_core', 'clinic'],
    beta_discount_percent: null,
    override_monthly_cents: null,
    beta_notes: null,
    beta_free_until: null,
    started_at: new Date().toISOString(),
    canceled_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...over,
  };
}

describe('Fase 1C/1D — origem de acesso e suspended', () => {
  it('Fundador sem preapproval mantém full', () => {
    const sub = base({
      status: 'beta',
      is_beta: true,
      mp_preapproval_id: null,
      access_grant_origin: 'founder_beta',
    });
    expect(computeAccessMode(sub)).toBe('full');
    expect(resolveAccessGrantOrigin(sub)).toBe('founder_beta');
  });

  it('cortesia admin não é receita e não usa status=active', () => {
    expect(isNonRevenueAccessGrant('admin_courtesy')).toBe(true);
    const mode = computeAccessModeFromCommercialState({
      status: 'trialing',
      is_beta: false,
      access_grant_origin: 'admin_courtesy',
      access_grant_expires_at: null,
      updated_at: new Date().toISOString(),
      pastDueGraceDays: 7,
    });
    expect(mode.access_mode).toBe('full');
    expect(mode.commercial_restriction).toBeNull();
  });

  it('suspended → soft_lock + continuity_only (não write-block global)', () => {
    const sub = base({
      status: 'suspended',
      is_beta: false,
      access_grant_origin: 'paid_contract',
    });
    const c = computeCommercialAccess(sub);
    expect(c.access_mode).toBe('soft_lock');
    expect(c.commercial_restriction).toBe('continuity_only');
  });

  it('active pago continua full', () => {
    expect(
      computeAccessMode(
        base({ status: 'active', is_beta: false, access_grant_origin: 'paid_contract' }),
      ),
    ).toBe('full');
  });

  it('past_due dentro da graça → full (não soft_lock)', () => {
    const mode = computeAccessModeFromCommercialState({
      status: 'past_due',
      is_beta: false,
      access_grant_origin: 'paid_contract',
      current_period_end: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      pastDueGraceDays: 7,
    });
    expect(mode.access_mode).toBe('full');
    expect(mode.commercial_restriction).toBeNull();
  });

  it('past_due pós-graça → read_history + continuity_only', () => {
    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const mode = computeAccessModeFromCommercialState({
      status: 'past_due',
      is_beta: false,
      access_grant_origin: 'paid_contract',
      current_period_end: old,
      updated_at: old,
      pastDueGraceDays: 7,
    });
    expect(mode.access_mode).toBe('read_history');
    expect(mode.commercial_restriction).toBe('continuity_only');
  });

  it('canceled ainda no período pago → full', () => {
    const future = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const mode = computeAccessModeFromCommercialState({
      status: 'canceled',
      is_beta: false,
      access_grant_origin: 'paid_contract',
      current_period_end: future,
      updated_at: new Date().toISOString(),
      pastDueGraceDays: 7,
    });
    expect(mode.access_mode).toBe('full');
  });

  it('trial expirado → continuity (não full)', () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const mode = computeAccessModeFromCommercialState({
      status: 'trialing',
      is_beta: false,
      access_grant_origin: 'trial',
      access_grant_expires_at: past,
      updated_at: past,
      pastDueGraceDays: 7,
    });
    expect(mode.access_mode).toBe('read_history');
    expect(mode.commercial_restriction).toBe('continuity_only');
  });

  it('clientes beta existentes não mudam para suspended', () => {
    expect(computeAccessMode(base())).toBe('full');
  });

  it('stale remoto: authorized não rebaixa para pending', () => {
    expect(shouldApplyRemotePreapprovalStatus('authorized', 'pending')).toBe(false);
  });
});
