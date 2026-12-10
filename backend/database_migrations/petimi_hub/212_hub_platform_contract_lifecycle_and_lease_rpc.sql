-- PetMi Hub SaaS — ciclo de vida do snapshot + apply de vigência com lease atômico.
-- Pré-requisito: 211. Sem chamadas externas. Sem cobrança.

-- Ponteiros (idempotente se 211 já criou).
ALTER TABLE public.clinic_hub_subscriptions
  ADD COLUMN IF NOT EXISTS current_contract_snapshot_id uuid,
  ADD COLUMN IF NOT EXISTS pending_contract_snapshot_id uuid;

-- Confirmação auditável de preço (append-only events já existem; esta tabela registra verificações).
CREATE TABLE IF NOT EXISTS public.hub_platform_price_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id uuid NOT NULL REFERENCES public.hub_platform_contract_snapshots(id) ON DELETE CASCADE,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  previous_provenance text,
  previous_amount_cents integer,
  new_provenance text NOT NULL,
  new_amount_cents integer,
  new_verification_status text NOT NULL,
  actor_user_id uuid,
  reason text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.hub_platform_price_verifications IS
  'Confirmação posterior de preço. Não UPDATE no snapshot: gera nova versão contratada via app + audit aqui.';

ALTER TABLE public.hub_platform_price_verifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hub_platform_price_verifications FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE public.hub_platform_price_verifications TO service_role;
GRANT ALL ON TABLE public.hub_platform_price_verifications TO postgres;

-- Apply de vigência + fence de lease na MESMA transação (não check-then-act).
CREATE OR REPLACE FUNCTION public.hub_platform_apply_period_with_lease(
  p_inbox_id uuid,
  p_lease_owner text,
  p_lease_generation integer,
  p_auth_payment_id text,
  p_clinic_id uuid,
  p_period_end timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  lease_ok boolean := false;
  marked_id uuid;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.hub_platform_billing_webhook_inbox i
    WHERE i.id = p_inbox_id
      AND i.lease_owner = p_lease_owner
      AND i.lease_generation = p_lease_generation
      AND i.status = 'processing'
      AND (i.leased_until IS NULL OR i.leased_until >= now())
  ) INTO lease_ok;

  IF NOT lease_ok THEN
    RETURN false;
  END IF;

  UPDATE public.hub_platform_billing_payments
  SET
    period_applied = true,
    period_target_end = p_period_end,
    commercial_effects_status = 'period_applied',
    updated_at = now()
  WHERE mp_authorized_payment_id = p_auth_payment_id
    AND period_applied = false
  RETURNING id INTO marked_id;

  IF marked_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.clinic_hub_subscriptions
  SET current_period_end = p_period_end, updated_at = now()
  WHERE clinic_id = p_clinic_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.hub_platform_apply_period_with_lease(uuid, text, integer, text, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_platform_apply_period_with_lease(uuid, text, integer, text, uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_platform_apply_period_with_lease(uuid, text, integer, text, uuid, timestamptz) TO postgres;

COMMENT ON FUNCTION public.hub_platform_apply_period_with_lease(uuid, text, integer, text, uuid, timestamptz) IS
  'Fence atômico: só aplica vigência se o lease da inbox ainda for do worker.';

NOTIFY pgrst, 'reload schema';
