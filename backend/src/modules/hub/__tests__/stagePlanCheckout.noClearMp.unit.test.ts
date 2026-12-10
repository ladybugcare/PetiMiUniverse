/**
 * Garante que stagePlanCheckout não zera mp_preapproval_id (regressão Fase 1A).
 */
const mockUpdateEq = jest.fn();
const mockFrom = jest.fn();

jest.mock('../../../config/supabase.js', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockFrom(...args),
  },
}));

import { stagePlanCheckout } from '../hubSubscriptionService.js';

describe('stagePlanCheckout não limpa mp_preapproval_id', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdateEq.mockResolvedValue({ data: null, error: null });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'hub_platform_plans') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'a1000000-0000-4000-8000-000000000002',
                  slug: 'solo',
                  name: 'Essencial',
                  monthly_price_cents: 14900,
                  active: true,
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'clinic_hub_subscriptions') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'sub-1',
                  clinic_id: 'clinic-1',
                  base_plan_id: 'a1000000-0000-4000-8000-000000000001',
                  status: 'beta',
                  is_beta: true,
                  beta_free_until: null,
                  beta_discount_percent: null,
                  override_monthly_cents: null,
                  beta_notes: null,
                  enabled_modules: ['hub_core'],
                  started_at: new Date().toISOString(),
                  canceled_at: null,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                  mp_preapproval_id: 'mp-keep-me',
                  pending_plan_id: null,
                  current_period_end: null,
                  hub_platform_plans: {
                    slug: 'beta',
                    name: 'Beta',
                    max_units: null,
                    max_users: null,
                    monthly_price_cents: 0,
                    plan_config: null,
                  },
                },
                error: null,
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            expect(payload).not.toHaveProperty('mp_preapproval_id');
            expect(payload.pending_plan_id).toBe('a1000000-0000-4000-8000-000000000002');
            return { eq: mockUpdateEq };
          },
        };
      }
      throw new Error(`tabela inesperada ${table}`);
    });
  });

  it('em assinatura beta vigente só grava pending_plan_id', async () => {
    const result = await stagePlanCheckout('clinic-1', 'solo');
    expect(result.planName).toBe('Essencial');
    expect(result.amountCents).toBe(14900);
    expect(mockUpdateEq).toHaveBeenCalled();
  });
});
