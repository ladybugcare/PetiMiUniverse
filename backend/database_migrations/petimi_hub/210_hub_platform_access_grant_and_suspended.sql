-- PetMi Hub SaaS — Fase 1C complement + 1D fundação.
-- Origem de acesso comercial (sem fingir cobrança), status suspended, efeitos comerciais incompletos.
-- Pré-requisitos: 209. Não altera Fundadores existentes. Não aplica restrições novas automaticamente.

-- Status comercial: suspended (acesso = soft_lock / continuidade; NÃO é bloqueio global de escrita).
ALTER TABLE public.clinic_hub_subscriptions
  DROP CONSTRAINT IF EXISTS clinic_hub_subscriptions_status_check;

ALTER TABLE public.clinic_hub_subscriptions
  ADD CONSTRAINT clinic_hub_subscriptions_status_check
  CHECK (status IN (
    'beta',
    'trialing',
    'active',
    'past_due',
    'canceled',
    'pending_payment',
    'suspended'
  ));

-- Origem do direito de acesso (separada de status pago / receita).
ALTER TABLE public.clinic_hub_subscriptions
  ADD COLUMN IF NOT EXISTS access_grant_origin text
    CHECK (
      access_grant_origin IS NULL OR access_grant_origin IN (
        'paid_contract',
        'founder_beta',
        'trial',
        'admin_courtesy',
        'special_contract'
      )
    ),
  ADD COLUMN IF NOT EXISTS access_grant_reason text,
  ADD COLUMN IF NOT EXISTS access_grant_actor_user_id uuid,
  ADD COLUMN IF NOT EXISTS access_grant_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS access_grant_conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS access_grant_granted_at timestamptz;

COMMENT ON COLUMN public.clinic_hub_subscriptions.access_grant_origin IS
  'Origem do direito de acesso. Cortesia/Fundador/trial NÃO simulam cobrança nem period_applied.';
COMMENT ON COLUMN public.clinic_hub_subscriptions.status IS
  'Estado comercial. suspended → access_mode soft_lock (continuidade operacional), sem write-block global.';

-- Backfill seguro: Fundadores/beta existentes.
UPDATE public.clinic_hub_subscriptions
SET
  access_grant_origin = 'founder_beta',
  access_grant_granted_at = COALESCE(access_grant_granted_at, started_at, created_at),
  access_grant_reason = COALESCE(access_grant_reason, beta_notes, 'Programa Beta / Parceiro Fundador')
WHERE is_beta = true
  AND access_grant_origin IS NULL;

UPDATE public.clinic_hub_subscriptions
SET
  access_grant_origin = 'trial',
  access_grant_granted_at = COALESCE(access_grant_granted_at, started_at, created_at)
WHERE status = 'trialing'
  AND is_beta = false
  AND access_grant_origin IS NULL;

UPDATE public.clinic_hub_subscriptions
SET
  access_grant_origin = 'paid_contract',
  access_grant_granted_at = COALESCE(access_grant_granted_at, started_at, created_at)
WHERE status = 'active'
  AND is_beta = false
  AND mp_preapproval_id IS NOT NULL
  AND access_grant_origin IS NULL;

-- Pipeline de efeitos comerciais do pagamento (dedupe ≠ processamento completo).
ALTER TABLE public.hub_platform_billing_payments
  ADD COLUMN IF NOT EXISTS period_target_end timestamptz,
  ADD COLUMN IF NOT EXISTS commercial_effects_status text NOT NULL DEFAULT 'none'
    CHECK (commercial_effects_status IN (
      'none',
      'competence_unresolved',
      'period_pending',
      'period_applied',
      'activation_pending',
      'complete'
    )),
  ADD COLUMN IF NOT EXISTS processing_lease_owner text;

COMMENT ON COLUMN public.hub_platform_billing_payments.commercial_effects_status IS
  'Estágio dos efeitos comerciais. Pagamento espelhado pode existir sem complete.';

-- Lease fencing na inbox: gerações para impedir worker expirado gravar resultado.
ALTER TABLE public.hub_platform_billing_webhook_inbox
  ADD COLUMN IF NOT EXISTS lease_generation integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.hub_platform_claim_billing_inbox_item(
  p_inbox_id uuid,
  p_lease_owner text,
  p_lease_seconds integer DEFAULT 60
)
RETURNS public.hub_platform_billing_webhook_inbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  claimed public.hub_platform_billing_webhook_inbox;
BEGIN
  UPDATE public.hub_platform_billing_webhook_inbox
  SET
    status = 'processing',
    attempts = attempts + 1,
    leased_until = now() + make_interval(secs => GREATEST(5, p_lease_seconds)),
    lease_owner = p_lease_owner,
    lease_generation = COALESCE(lease_generation, 0) + 1,
    updated_at = now()
  WHERE id = p_inbox_id
    AND (
      status IN ('received', 'failed')
      OR (status = 'processing' AND leased_until IS NOT NULL AND leased_until < now())
    )
    AND (leased_until IS NULL OR leased_until < now())
  RETURNING * INTO claimed;

  RETURN claimed;
END;
$$;

REVOKE ALL ON FUNCTION public.hub_platform_claim_billing_inbox_item(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_platform_claim_billing_inbox_item(uuid, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_platform_claim_billing_inbox_item(uuid, text, integer) TO postgres;

NOTIFY pgrst, 'reload schema';
