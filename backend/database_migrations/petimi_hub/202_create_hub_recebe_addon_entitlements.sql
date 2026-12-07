-- PetMi Recebe — add-on comercial (entitlement canônico por clínica).
-- Não espelhar em clinic_hub_subscriptions.enabled_modules.
-- Pré-requisitos: clinics, hub_platform_modules (082).

INSERT INTO public.hub_platform_modules (
  id, slug, name, description, monthly_price_cents, maps_to_entitlement, sort_order, active
) VALUES (
  'b1000000-0000-4000-8000-000000000010',
  'recebe',
  'Petmi Recebe',
  'Cobrança online ao tutor via provedores de pagamento (ex.: InfinitePay). Add-on opcional.',
  NULL,
  'module.recebe',
  100,
  true
)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  maps_to_entitlement = EXCLUDED.maps_to_entitlement,
  sort_order = EXCLUDED.sort_order,
  active = EXCLUDED.active,
  updated_at = now();

CREATE TABLE IF NOT EXISTS public.clinic_hub_addon_entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  module_slug text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'canceled')),
  source text NOT NULL
    CHECK (source IN (
      'founder_comp', 'promo', 'manual', 'plan_included', 'addon_purchase', 'internal_dev'
    )),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  reason text,
  notes text,
  activated_at timestamptz NOT NULL DEFAULT now(),
  suspended_at timestamptz,
  canceled_at timestamptz,
  updated_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_hub_addon_entitlements_clinic_module_unique UNIQUE (clinic_id, module_slug),
  CONSTRAINT clinic_hub_addon_entitlements_ends_after_starts
    CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_clinic_hub_addon_entitlements_clinic_status
  ON public.clinic_hub_addon_entitlements (clinic_id, status);

COMMENT ON TABLE public.clinic_hub_addon_entitlements IS
  'Grants de add-ons SaaS por clínica (autoridade canônica). is_beta NÃO libera sozinho.';

CREATE TABLE IF NOT EXISTS public.clinic_hub_addon_entitlement_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  entitlement_id uuid NOT NULL REFERENCES public.clinic_hub_addon_entitlements(id) ON DELETE CASCADE,
  module_slug text NOT NULL,
  action text NOT NULL,
  from_status text,
  to_status text,
  source text,
  actor_user_id uuid,
  reason text,
  details_sanitized jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_clinic_hub_addon_entitlement_events_clinic
  ON public.clinic_hub_addon_entitlement_events (clinic_id, created_at DESC);

ALTER TABLE public.clinic_hub_addon_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinic_hub_addon_entitlement_events ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';
