import { apiRequest } from '@petimi/web-core';

export type HubSessionClinicUser = {
  id: string | null;
  clinic_id: string | null;
  user_id: string;
  role: string;
  status: string;
  unit_id: string | null;
  operational_areas?: string[];
  first_login_at?: string | null;
  first_login_completed_at?: string | null;
  onboarding_state?: Record<string, unknown>;
};

export type HubSubscriptionSession = {
  status: string;
  is_beta: boolean;
  base_plan_slug: string | null;
  enabled_modules: string[];
  beta_free_until: string | null;
  disabled_operational_areas?: string[];
  max_units?: number | null;
  max_users?: number | null;
  usage?: { units: number; users: number };
  limits_exceeded?: { units: boolean; users: boolean };
  access_mode?: 'full' | 'soft_lock' | 'read_history';
  plan_config?: {
    default_modules?: string[];
    locked_modules?: boolean;
    disabled_operational_areas?: string[];
    unit_label?: string;
  } | null;
};

export type HubFiscalFeatureSession = {
  enabled: boolean;
  environment: 'homologation' | 'disabled';
  gate0_status: 'closed';
  production_emission_blocked: true;
  transmission_enabled: false;
  nfe55_commercial_enabled: false;
};

export type HubSessionFeatures = {
  fiscal?: HubFiscalFeatureSession;
};

export type HubSessionContext = {
  clinicUser: HubSessionClinicUser | null;
  onboarding: {
    clinicId: string | null;
    clinicStatus?: string | null;
    hasUnits: boolean;
    needsOnboarding: boolean;
    shouldCompleteClinicProfile: boolean;
    shouldCompleteFirstUnit?: boolean;
  };
  subscription?: HubSubscriptionSession | null;
  features?: HubSessionFeatures;
};

export function applyHubSessionContext(ctx: HubSessionContext): string | null {
  if (ctx.clinicUser) {
    localStorage.setItem('clinic_user', JSON.stringify(ctx.clinicUser));
  }
  if (ctx.onboarding) {
    localStorage.setItem('clinicOnboarding', JSON.stringify(ctx.onboarding));
  }
  if (ctx.subscription) {
    localStorage.setItem('hub_subscription', JSON.stringify(ctx.subscription));
  } else {
    localStorage.removeItem('hub_subscription');
  }
  if (ctx.features) {
    localStorage.setItem('hub_features', JSON.stringify(ctx.features));
  } else {
    localStorage.removeItem('hub_features');
  }
  const clinicId = ctx.clinicUser?.clinic_id || ctx.onboarding?.clinicId || null;
  if (clinicId) {
    try {
      window.dispatchEvent(new Event('petimi:clinic-storage-updated'));
    } catch {
      /* ignore */
    }
  }
  return clinicId;
}

export const hubSessionApi = {
  getContext(): Promise<HubSessionContext> {
    return apiRequest('/api/hub/session/context') as Promise<HubSessionContext>;
  },

  getPlans() {
    return apiRequest('/api/hub/subscription/plans') as Promise<{
      mode: 'beta_only' | 'catalog';
      mercado_pago_configured?: boolean;
      paid_plans?: Array<{
        slug: string;
        name: string;
        description: string | null;
        max_units: number | null;
        max_users: number | null;
        monthly_price_cents: number | null;
        sort_order: number;
      }>;
      plans: Array<{
        slug: string;
        name: string;
        description: string | null;
        max_units: number | null;
        max_users: number | null;
        monthly_price_cents: number | null;
        sort_order: number;
      }>;
      modules: Array<{
        slug: string;
        name: string;
        description: string | null;
        monthly_price_cents: number | null;
        maps_to_entitlement: string;
        sort_order: number;
      }>;
    }>;
  },
};
