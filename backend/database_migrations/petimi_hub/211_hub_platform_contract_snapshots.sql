-- PetMi Hub SaaS — Fase 1E: snapshot contratual imutável + backfill não destrutivo.
-- Não cobra, não cria preapproval, não reduz acesso, não altera preços negociados.
-- Preço do catálogo NÃO é tratado como valor historicamente contratado.
-- Pré-requisito: 210.

CREATE TABLE IF NOT EXISTS public.hub_platform_contract_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.clinic_hub_subscriptions(id) ON DELETE SET NULL,
  version integer NOT NULL,
  -- lifecycle no INSERT: latest ≠ vigente. Só current_contract_snapshot_id na assinatura ativa.
  lifecycle_role text NOT NULL DEFAULT 'backfill'
    CHECK (lifecycle_role IN (
      'intent_quote',
      'contracted',
      'admin_grant',
      'backfill'
    )),
  plan_id uuid,
  plan_slug text,
  plan_name text,
  amount_cents integer,
  -- Procedência do valor (não confundir hint de catálogo com contrato).
  price_provenance text
    CHECK (
      price_provenance IS NULL OR price_provenance IN (
        'admin_override',
        'benefit_non_revenue',
        'provider_confirmed',
        'verified_manual',
        'catalog_inferred_unverified',
        'unknown_needs_review'
      )
    ),
  price_verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (price_verification_status IN (
      'unverified',
      'verified',
      'rejected',
      'not_applicable'
    )),
  catalog_hint_cents integer,
  currency text NOT NULL DEFAULT 'BRL',
  billing_period text NOT NULL DEFAULT 'month',
  enabled_modules jsonb NOT NULL DEFAULT '[]'::jsonb,
  plan_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  max_units integer,
  max_users integer,
  special_conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  access_grant_origin text,
  revenue_eligible boolean NOT NULL DEFAULT false,
  checkout_intent_id uuid,
  mp_preapproval_id text,
  previous_snapshot_id uuid,
  source text NOT NULL CHECK (source IN ('checkout_intent', 'admin_grant', 'backfill', 'legacy_review')),
  legacy_review boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_platform_contract_snapshots_clinic_version UNIQUE (clinic_id, version)
);

CREATE INDEX IF NOT EXISTS idx_hub_contract_snapshots_clinic
  ON public.hub_platform_contract_snapshots (clinic_id, version DESC);

CREATE INDEX IF NOT EXISTS idx_hub_contract_snapshots_intent
  ON public.hub_platform_contract_snapshots (checkout_intent_id)
  WHERE checkout_intent_id IS NOT NULL;

COMMENT ON TABLE public.hub_platform_contract_snapshots IS
  'Condições capturadas/contratadas. Append-only. Snapshot mais recente ≠ vigente.';
COMMENT ON COLUMN public.hub_platform_contract_snapshots.lifecycle_role IS
  'intent_quote=checkout ainda não pago; contracted=direitos comerciais; admin_grant/backfill conforme origem.';
COMMENT ON COLUMN public.hub_platform_contract_snapshots.amount_cents IS
  'Valor contratado só com procedência confiável. Nunca o catálogo atual como prova histórica.';
COMMENT ON COLUMN public.hub_platform_contract_snapshots.catalog_hint_cents IS
  'Hint do catálogo no momento do backfill — NÃO gera MRR nem direitos.';

CREATE OR REPLACE FUNCTION public.hub_platform_contract_snapshots_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'hub_platform_contract_snapshots é append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_hub_contract_snapshots_immutable ON public.hub_platform_contract_snapshots;
CREATE TRIGGER trg_hub_contract_snapshots_immutable
  BEFORE UPDATE OR DELETE ON public.hub_platform_contract_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.hub_platform_contract_snapshots_immutable();

ALTER TABLE public.hub_platform_contract_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hub_platform_contract_snapshots FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE public.hub_platform_contract_snapshots TO service_role;
GRANT ALL ON TABLE public.hub_platform_contract_snapshots TO postgres;

-- Ponteiros na assinatura: contrato vigente vs quote pendente (não confundir).
ALTER TABLE public.clinic_hub_subscriptions
  ADD COLUMN IF NOT EXISTS current_contract_snapshot_id uuid,
  ADD COLUMN IF NOT EXISTS pending_contract_snapshot_id uuid;

COMMENT ON COLUMN public.clinic_hub_subscriptions.current_contract_snapshot_id IS
  'Snapshot contratado vigente. Intent abandonado nunca aponta aqui.';
COMMENT ON COLUMN public.clinic_hub_subscriptions.pending_contract_snapshot_id IS
  'Quote de checkout em andamento. Não substitui o contrato vigente.';

-- Backfill v1. Idempotente. Não inventa preço contratado a partir do catálogo.
INSERT INTO public.hub_platform_contract_snapshots (
  clinic_id, subscription_id, version, lifecycle_role,
  plan_id, plan_slug, plan_name,
  amount_cents, price_provenance, price_verification_status, catalog_hint_cents,
  currency, billing_period, enabled_modules, plan_config,
  max_units, max_users, special_conditions, access_grant_origin, revenue_eligible,
  mp_preapproval_id, source, legacy_review
)
SELECT
  s.clinic_id,
  s.id,
  1,
  'backfill',
  s.base_plan_id,
  p.slug,
  p.name,
  CASE
    WHEN s.override_monthly_cents IS NOT NULL THEN s.override_monthly_cents
    ELSE NULL
  END,
  CASE
    WHEN s.override_monthly_cents IS NOT NULL THEN 'admin_override'
    WHEN s.is_beta IS TRUE OR s.status = 'beta' THEN 'benefit_non_revenue'
    ELSE 'unknown_needs_review'
  END,
  CASE
    WHEN s.override_monthly_cents IS NOT NULL THEN 'verified'
    WHEN s.is_beta IS TRUE OR s.status = 'beta' THEN 'not_applicable'
    ELSE 'unverified'
  END,
  p.monthly_price_cents,
  'BRL',
  'month',
  to_jsonb(COALESCE(s.enabled_modules, ARRAY['hub_core']::text[])),
  COALESCE(p.plan_config, '{}'::jsonb),
  CASE WHEN s.is_beta IS TRUE THEN NULL ELSE p.max_units END,
  CASE WHEN s.is_beta IS TRUE THEN NULL ELSE p.max_users END,
  jsonb_build_object(
    'is_beta', s.is_beta,
    'override_monthly_cents', s.override_monthly_cents,
    'beta_free_until', s.beta_free_until,
    'beta_notes', s.beta_notes,
    'limits_enforced', NOT COALESCE(s.is_beta, false),
    'status_at_backfill', s.status,
    'catalog_hint_not_contract', true
  ),
  COALESCE(
    s.access_grant_origin,
    CASE
      WHEN s.is_beta IS TRUE OR s.status = 'beta' THEN 'founder_beta'
      WHEN s.status = 'trialing' THEN 'trial'
      WHEN s.status = 'active' AND s.mp_preapproval_id IS NOT NULL THEN 'paid_contract'
      WHEN s.status = 'active' THEN 'special_contract'
      ELSE NULL
    END
  ),
  false,
  s.mp_preapproval_id,
  CASE
    WHEN s.override_monthly_cents IS NOT NULL THEN 'backfill'
    WHEN s.is_beta IS TRUE OR s.status = 'beta' THEN 'backfill'
    ELSE 'legacy_review'
  END,
  CASE
    WHEN s.override_monthly_cents IS NOT NULL THEN false
    WHEN s.is_beta IS TRUE OR s.status = 'beta' THEN false
    ELSE true
  END
FROM public.clinic_hub_subscriptions s
LEFT JOIN public.hub_platform_plans p ON p.id = s.base_plan_id
WHERE NOT EXISTS (
  SELECT 1 FROM public.hub_platform_contract_snapshots snap
  WHERE snap.clinic_id = s.clinic_id
);

-- Fundadores/beta/override verificados: apontar current sem conferir MRR.
UPDATE public.clinic_hub_subscriptions s
SET current_contract_snapshot_id = snap.id
FROM public.hub_platform_contract_snapshots snap
WHERE snap.clinic_id = s.clinic_id
  AND snap.version = 1
  AND s.current_contract_snapshot_id IS NULL
  AND (
    s.is_beta IS TRUE
    OR s.status = 'beta'
    OR s.override_monthly_cents IS NOT NULL
  );

NOTIFY pgrst, 'reload schema';
