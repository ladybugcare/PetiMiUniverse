-- PetMi Hub SaaS — Fase 1A: checkout intents + histórico de preapprovals (anti-duplicidade).
-- Pré-requisitos: 082, 119.
-- NÃO gera cobrança, NÃO altera is_beta / override / entitlements de clientes existentes.
-- Domínio SaaS apenas — distinto de hub_payment_intents (Petmi Recebe / tutor).

-- ---------------------------------------------------------------------------
-- Histórico de preapprovals Mercado Pago (nunca apagar)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hub_platform_preapprovals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.clinic_hub_subscriptions(id) ON DELETE SET NULL,
  checkout_intent_id uuid,
  mp_preapproval_id text NOT NULL,
  external_reference text NOT NULL,
  provider_env text NOT NULL DEFAULT 'unknown'
    CHECK (provider_env IN ('test', 'prod', 'unknown')),
  status text NOT NULL,
  amount_cents integer CHECK (amount_cents IS NULL OR amount_cents >= 0),
  currency text NOT NULL DEFAULT 'BRL',
  billing_period text NOT NULL DEFAULT 'month'
    CHECK (billing_period IN ('month', 'year')),
  init_point text,
  sandbox_init_point text,
  chargeable_current boolean NOT NULL DEFAULT false,
  legacy_clinic_external_reference boolean NOT NULL DEFAULT false,
  raw_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_platform_preapprovals_mp_id_unique UNIQUE (mp_preapproval_id)
);

CREATE INDEX IF NOT EXISTS idx_hub_platform_preapprovals_clinic
  ON public.hub_platform_preapprovals (clinic_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_hub_platform_preapprovals_ext_ref
  ON public.hub_platform_preapprovals (external_reference);

-- No máximo uma recorrência marcada como cobrável vigente por clínica.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_platform_preapproval_chargeable_current
  ON public.hub_platform_preapprovals (clinic_id)
  WHERE chargeable_current = true;

COMMENT ON TABLE public.hub_platform_preapprovals IS
  'Histórico SaaS de preapprovals Mercado Pago (mensalidade Hub). Nunca misturar com hub_payment_*.';
COMMENT ON COLUMN public.hub_platform_preapprovals.chargeable_current IS
  'True somente para a recorrência vigente apta a cobrar (pending utilizável ou authorized/paused).';
COMMENT ON COLUMN public.hub_platform_preapprovals.legacy_clinic_external_reference IS
  'True quando external_reference legado = clinic_id (pré-Fase 1A).';

-- ---------------------------------------------------------------------------
-- Checkout intents (idempotência Hub-first)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hub_platform_checkout_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.clinic_hub_subscriptions(id) ON DELETE SET NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  plan_slug text NOT NULL,
  plan_id uuid NOT NULL REFERENCES public.hub_platform_plans(id),
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  currency text NOT NULL DEFAULT 'BRL',
  billing_period text NOT NULL DEFAULT 'month'
    CHECK (billing_period IN ('month', 'year')),
  external_reference text NOT NULL,
  provider_env text NOT NULL DEFAULT 'unknown'
    CHECK (provider_env IN ('test', 'prod', 'unknown')),
  state text NOT NULL DEFAULT 'created'
    CHECK (state IN (
      'created',
      'mp_submitted',
      'mp_confirmed',
      'failed',
      'outcome_unknown',
      'abandoned'
    )),
  execution_token uuid,
  mp_preapproval_id text,
  init_point text,
  sandbox_init_point text,
  payer_email text,
  last_error text,
  entitlements_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  mp_submitted_at timestamptz,
  mp_confirmed_at timestamptz,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_platform_checkout_intents_clinic_idem_unique
    UNIQUE (clinic_id, idempotency_key),
  CONSTRAINT hub_platform_checkout_intents_ext_ref_unique
    UNIQUE (external_reference)
);

COMMENT ON COLUMN public.hub_platform_checkout_intents.entitlements_snapshot IS
  'Snapshot imutável do que o intent contratou (plan_slug/plan_id/enabled_modules). Fonte de verdade vs pending_plan_id mutável.';

-- No máximo um intent de criação em voo por estabelecimento (keys distintas não furam).
CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_platform_checkout_intent_inflight
  ON public.hub_platform_checkout_intents (clinic_id)
  WHERE state IN ('created', 'mp_submitted', 'outcome_unknown');

CREATE INDEX IF NOT EXISTS idx_hub_platform_checkout_intents_clinic_state
  ON public.hub_platform_checkout_intents (clinic_id, state, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_hub_platform_checkout_intents_mp_id
  ON public.hub_platform_checkout_intents (mp_preapproval_id)
  WHERE mp_preapproval_id IS NOT NULL;

COMMENT ON TABLE public.hub_platform_checkout_intents IS
  'Intents de contratação SaaS Hub. Idempotência Hub-first; POST /preapproval só após claim created→mp_submitted.';
COMMENT ON COLUMN public.hub_platform_checkout_intents.external_reference IS
  'Referência imutável enviada ao MP (hub_sub_intent_<uuid>). Persistida antes da chamada HTTP.';
COMMENT ON COLUMN public.hub_platform_checkout_intents.state IS
  'created|mp_submitted|mp_confirmed|failed|outcome_unknown|abandoned. outcome_unknown bloqueia nova criação.';

ALTER TABLE public.hub_platform_preapprovals
  DROP CONSTRAINT IF EXISTS hub_platform_preapprovals_intent_fk;
ALTER TABLE public.hub_platform_preapprovals
  ADD CONSTRAINT hub_platform_preapprovals_intent_fk
  FOREIGN KEY (checkout_intent_id)
  REFERENCES public.hub_platform_checkout_intents(id)
  ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Claim atômico: created → mp_submitted (exclusivo entre instâncias)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hub_platform_claim_checkout_intent(p_intent_id uuid)
RETURNS public.hub_platform_checkout_intents
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  claimed public.hub_platform_checkout_intents;
BEGIN
  UPDATE public.hub_platform_checkout_intents
  SET
    state = 'mp_submitted',
    mp_submitted_at = now(),
    updated_at = now(),
    execution_token = gen_random_uuid()
  WHERE id = p_intent_id
    AND state = 'created'
  RETURNING * INTO claimed;

  RETURN claimed; -- NULL se outro processo já claimou ou estado ≠ created
END;
$$;

COMMENT ON FUNCTION public.hub_platform_claim_checkout_intent(uuid) IS
  'Transição atômica created→mp_submitted antes do POST Mercado Pago. Só um executor obtém a linha.';

REVOKE ALL ON FUNCTION public.hub_platform_claim_checkout_intent(uuid) FROM PUBLIC;
-- Backend usa service_role (bypassa RLS). Não conceder a anon/authenticated.
GRANT EXECUTE ON FUNCTION public.hub_platform_claim_checkout_intent(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_platform_claim_checkout_intent(uuid) TO postgres;

-- RLS: tabelas SaaS só via service_role/backend (sem policies para anon/authenticated).
ALTER TABLE public.hub_platform_checkout_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_platform_preapprovals ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.hub_platform_checkout_intents FROM PUBLIC;
REVOKE ALL ON TABLE public.hub_platform_preapprovals FROM PUBLIC;
GRANT ALL ON TABLE public.hub_platform_checkout_intents TO service_role;
GRANT ALL ON TABLE public.hub_platform_preapprovals TO service_role;
GRANT ALL ON TABLE public.hub_platform_checkout_intents TO postgres;
GRANT ALL ON TABLE public.hub_platform_preapprovals TO postgres;

-- ---------------------------------------------------------------------------
-- Backfill não destrutivo a partir de clinic_hub_subscriptions.mp_preapproval_id
-- ---------------------------------------------------------------------------
INSERT INTO public.hub_platform_preapprovals (
  clinic_id,
  subscription_id,
  mp_preapproval_id,
  external_reference,
  provider_env,
  status,
  chargeable_current,
  legacy_clinic_external_reference,
  raw_snapshot,
  created_at,
  updated_at
)
SELECT
  s.clinic_id,
  s.id,
  s.mp_preapproval_id,
  s.clinic_id::text,
  'unknown',
  CASE
    WHEN s.status IN ('active', 'pending_payment', 'past_due') THEN 'pending_or_active_legacy'
    WHEN s.status = 'canceled' THEN 'cancelled'
    ELSE 'unknown_legacy'
  END,
  CASE
    WHEN s.status IN ('active', 'pending_payment', 'past_due') THEN true
    ELSE false
  END,
  true,
  jsonb_build_object('source', 'backfill_207', 'subscription_status', s.status),
  coalesce(s.updated_at, now()),
  now()
FROM public.clinic_hub_subscriptions s
WHERE s.mp_preapproval_id IS NOT NULL
  AND length(trim(s.mp_preapproval_id)) > 0
ON CONFLICT (mp_preapproval_id) DO NOTHING;

-- Invariante compartilhado Fase 1B (documentação SQL — implementação na 1B):
-- Extensão de vigência idempotente por (payment_id) E por competência financeira;
-- pagamentos distintos do mesmo ciclo não estendem vigência duas vezes;
-- duplicatas → conciliação, não double-extend.
COMMENT ON TABLE public.clinic_hub_subscriptions IS
  'Assinatura SaaS Hub. Vigência: Fase 1B deve estender current_period_* de forma idempotente por payment_id e competência (sem double-extend).';

NOTIFY pgrst, 'reload schema';
