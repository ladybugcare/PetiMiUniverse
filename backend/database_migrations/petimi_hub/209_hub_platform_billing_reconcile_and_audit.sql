-- PetMi Hub SaaS — follow-up 1B/1C: claim atômico da inbox, audit richer, payment outcomes, reconcile support.
-- Pré-requisitos: 208. Não gera cobrança; não altera Fundadores.

-- Claim exclusivo da inbox (evita dois workers no mesmo item).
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
  -- received|failed; OU processing com lease expirado (crash recovery).
  UPDATE public.hub_platform_billing_webhook_inbox
  SET
    status = 'processing',
    attempts = attempts + 1,
    leased_until = now() + make_interval(secs => GREATEST(5, p_lease_seconds)),
    lease_owner = p_lease_owner,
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

-- Audit: correlação + estados
ALTER TABLE public.hub_platform_billing_events
  ADD COLUMN IF NOT EXISTS correlation_id text,
  ADD COLUMN IF NOT EXISTS from_state text,
  ADD COLUMN IF NOT EXISTS to_state text,
  ADD COLUMN IF NOT EXISTS actor_type text
    CHECK (actor_type IS NULL OR actor_type IN (
      'webhook', 'sync', 'reconcile', 'admin', 'system', 'cron'
    ));

CREATE INDEX IF NOT EXISTS idx_hub_platform_billing_events_correlation
  ON public.hub_platform_billing_events (correlation_id)
  WHERE correlation_id IS NOT NULL;

-- Pagamentos: outcome para estorno/chargeback sem política comercial automática
ALTER TABLE public.hub_platform_billing_payments
  ADD COLUMN IF NOT EXISTS payment_outcome text
    CHECK (payment_outcome IS NULL OR payment_outcome IN (
      'approved', 'rejected', 'refunded', 'partial_refund', 'charged_back', 'pending', 'unknown'
    )),
  ADD COLUMN IF NOT EXISTS competence_source text
    CHECK (competence_source IS NULL OR competence_source IN (
      'debit_date', 'date_created', 'unknown'
    ));

-- Preapproval: evita overwrite com snapshot remoto mais antigo
ALTER TABLE public.hub_platform_preapprovals
  ADD COLUMN IF NOT EXISTS mp_status_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_remote_status text,
  ADD COLUMN IF NOT EXISTS last_reconciled_at timestamptz;

COMMENT ON FUNCTION public.hub_platform_claim_billing_inbox_item(uuid, text, integer) IS
  'Claim atômico received|failed → processing com lease. Só service_role.';
COMMENT ON COLUMN public.hub_platform_billing_payments.payment_outcome IS
  'Espelho de resultado financeiro. Estorno/chargeback registrados; vigência não reduzida automaticamente (política comercial pendente).';
COMMENT ON COLUMN public.hub_platform_billing_payments.competence_source IS
  'debit_date preferido para competência; nunca data do webhook.';

NOTIFY pgrst, 'reload schema';
