-- PetMi Hub SaaS — Fase 1B: inbox de webhooks MP, eventos, cobranças espelhadas.
-- Pré-requisitos: 207.
-- Domínio SaaS apenas (não misturar com hub_payment_webhook_inbox do Recebe).

CREATE TABLE IF NOT EXISTS public.hub_platform_billing_webhook_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid REFERENCES public.clinics(id) ON DELETE SET NULL,
  provider text NOT NULL DEFAULT 'mercadopago'
    CHECK (provider IN ('mercadopago')),
  dedupe_key text NOT NULL,
  source text NOT NULL CHECK (source IN ('webhook', 'sync', 'reconcile', 'admin_reprocess')),
  topic text,
  data_id text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'processing', 'processed', 'failed', 'dead', 'quarantine')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 8,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  leased_until timestamptz,
  lease_owner text,
  last_error text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_platform_billing_webhook_inbox_dedupe UNIQUE (provider, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_hub_platform_billing_inbox_poll
  ON public.hub_platform_billing_webhook_inbox (status, next_attempt_at)
  WHERE status IN ('received', 'failed');

CREATE TABLE IF NOT EXISTS public.hub_platform_billing_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid REFERENCES public.clinics(id) ON DELETE SET NULL,
  subscription_id uuid REFERENCES public.clinic_hub_subscriptions(id) ON DELETE SET NULL,
  checkout_intent_id uuid REFERENCES public.hub_platform_checkout_intents(id) ON DELETE SET NULL,
  inbox_id uuid REFERENCES public.hub_platform_billing_webhook_inbox(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  details_sanitized jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hub_platform_billing_events_clinic
  ON public.hub_platform_billing_events (clinic_id, created_at DESC);

-- Espelho local de cobranças recorrentes (authorized_payments / payments).
CREATE TABLE IF NOT EXISTS public.hub_platform_billing_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.clinic_hub_subscriptions(id) ON DELETE SET NULL,
  mp_preapproval_id text,
  mp_authorized_payment_id text,
  mp_payment_id text,
  status text NOT NULL,
  amount_cents integer,
  currency text NOT NULL DEFAULT 'BRL',
  billing_period_key text,
  provider_env text NOT NULL DEFAULT 'unknown'
    CHECK (provider_env IN ('test', 'prod', 'unknown')),
  raw_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  period_applied boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_platform_billing_payments_auth_pay_unique
    UNIQUE (mp_authorized_payment_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_platform_billing_payments_mp_payment
  ON public.hub_platform_billing_payments (mp_payment_id)
  WHERE mp_payment_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_platform_billing_period_applied
  ON public.hub_platform_billing_payments (clinic_id, billing_period_key)
  WHERE period_applied = true AND billing_period_key IS NOT NULL;

COMMENT ON TABLE public.hub_platform_billing_webhook_inbox IS
  'Inbox durável de webhooks Mercado Pago (SaaS Hub). ACK só após persistir.';
COMMENT ON TABLE public.hub_platform_billing_payments IS
  'Espelho de cobranças SaaS. Extensão de vigência idempotente por payment_id e billing_period_key (Fase 1B).';
COMMENT ON COLUMN public.hub_platform_billing_payments.billing_period_key IS
  'Competência financeira (ex. 2026-04). Pagamentos distintos do mesmo ciclo não double-extend.';

ALTER TABLE public.hub_platform_billing_webhook_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_platform_billing_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_platform_billing_payments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.hub_platform_billing_webhook_inbox FROM PUBLIC;
REVOKE ALL ON TABLE public.hub_platform_billing_events FROM PUBLIC;
REVOKE ALL ON TABLE public.hub_platform_billing_payments FROM PUBLIC;
GRANT ALL ON TABLE public.hub_platform_billing_webhook_inbox TO service_role, postgres;
GRANT ALL ON TABLE public.hub_platform_billing_events TO service_role, postgres;
GRANT ALL ON TABLE public.hub_platform_billing_payments TO service_role, postgres;

NOTIFY pgrst, 'reload schema';
