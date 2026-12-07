-- PetMi Recebe — configs/secrets versionados, intents, transactions, inbox, exceptions.
-- Pré-requisitos: 035 financial core, 102 charge bundles, 202 recebe entitlements.

-- ---------------------------------------------------------------------------
-- Provider config (clinic default + optional unit override) + versions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hub_tutor_payment_provider_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  unit_id uuid REFERENCES public.units(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('infinitepay')),
  status text NOT NULL DEFAULT 'incomplete'
    CHECK (status IN ('incomplete', 'ready', 'error', 'disabled')),
  public_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  health_error text,
  current_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_tutor_pay_cfg_clinic_provider
  ON public.hub_tutor_payment_provider_configs (clinic_id, provider)
  WHERE unit_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_tutor_pay_cfg_clinic_unit_provider
  ON public.hub_tutor_payment_provider_configs (clinic_id, unit_id, provider)
  WHERE unit_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.hub_tutor_payment_provider_config_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  config_id uuid NOT NULL REFERENCES public.hub_tutor_payment_provider_configs(id) ON DELETE CASCADE,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  version_number integer NOT NULL CHECK (version_number > 0),
  provider text NOT NULL,
  public_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (config_id, version_number)
);

CREATE TABLE IF NOT EXISTS public.hub_tutor_payment_provider_secrets (
  config_version_id uuid PRIMARY KEY
    REFERENCES public.hub_tutor_payment_provider_config_versions(id) ON DELETE CASCADE,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  purpose text NOT NULL DEFAULT 'api_key' CHECK (purpose IN ('api_key')),
  crypto_version text NOT NULL DEFAULT 'v1_aes_256_gcm_envelope',
  kek_key_id text NOT NULL,
  nonce_b64 text NOT NULL,
  auth_tag_b64 text NOT NULL,
  ciphertext_b64 text NOT NULL,
  aad text NOT NULL,
  api_key_last4 text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.hub_tutor_payment_provider_configs
  DROP CONSTRAINT IF EXISTS hub_tutor_pay_cfg_current_version_fk;
ALTER TABLE public.hub_tutor_payment_provider_configs
  ADD CONSTRAINT hub_tutor_pay_cfg_current_version_fk
  FOREIGN KEY (current_version_id)
  REFERENCES public.hub_tutor_payment_provider_config_versions(id)
  ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Payment intents + allocations (snapshot)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hub_payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  unit_id uuid REFERENCES public.units(id) ON DELETE SET NULL,
  guardian_id uuid REFERENCES public.hub_guardians(id) ON DELETE SET NULL,
  provider text NOT NULL CHECK (provider IN ('infinitepay')),
  channel text NOT NULL DEFAULT 'checkout_link' CHECK (channel IN ('checkout_link')),
  source_type text NOT NULL CHECK (source_type IN ('comanda', 'charge_bundle')),
  source_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN (
      'draft', 'creating', 'creation_unknown', 'open',
      'superseded', 'expired', 'cancelled_locally'
    )),
  order_nsu text NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL DEFAULT 'BRL',
  fingerprint text NOT NULL,
  request_payload jsonb NOT NULL,
  items_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  checkout_url text,
  checkout_slug text,
  valid_until timestamptz NOT NULL,
  single_payment boolean NOT NULL DEFAULT true,
  provider_config_id uuid REFERENCES public.hub_tutor_payment_provider_configs(id) ON DELETE SET NULL,
  provider_config_version_id uuid
    REFERENCES public.hub_tutor_payment_provider_config_versions(id) ON DELETE SET NULL,
  created_by_user_id uuid,
  superseded_by_intent_id uuid REFERENCES public.hub_payment_intents(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_payment_intents_order_nsu_clinic UNIQUE (clinic_id, order_nsu)
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_payment_intents_open_source
  ON public.hub_payment_intents (clinic_id, source_type, source_id)
  WHERE status IN ('open', 'creating', 'creation_unknown');

CREATE INDEX IF NOT EXISTS idx_hub_payment_intents_source
  ON public.hub_payment_intents (clinic_id, source_type, source_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.hub_payment_intent_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL REFERENCES public.hub_payment_intents(id) ON DELETE CASCADE,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  receivable_id uuid NOT NULL REFERENCES public.hub_receivables(id) ON DELETE RESTRICT,
  allocated_amount numeric(14, 2) NOT NULL CHECK (allocated_amount > 0),
  sort_order integer NOT NULL DEFAULT 0,
  UNIQUE (intent_id, receivable_id)
);

CREATE INDEX IF NOT EXISTS idx_hub_payment_intent_allocations_receivable
  ON public.hub_payment_intent_allocations (receivable_id);

-- ---------------------------------------------------------------------------
-- Provider transactions (money truth) — independent of ledger allocate
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hub_payment_provider_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('infinitepay')),
  intent_id uuid REFERENCES public.hub_payment_intents(id) ON DELETE SET NULL,
  provider_config_version_id uuid
    REFERENCES public.hub_tutor_payment_provider_config_versions(id) ON DELETE SET NULL,
  order_nsu text NOT NULL,
  transaction_nsu text NOT NULL,
  slug text NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  paid_amount_cents integer NOT NULL CHECK (paid_amount_cents > 0),
  capture_method text CHECK (capture_method IN ('pix', 'credit_card')),
  installments integer NOT NULL DEFAULT 1 CHECK (installments >= 1),
  receipt_url text,
  provider_status text NOT NULL DEFAULT 'paid'
    CHECK (provider_status IN ('paid', 'refund_reported')),
  accounting_status text NOT NULL DEFAULT 'unallocated'
    CHECK (accounting_status IN (
      'unallocated', 'allocated', 'partially_allocated',
      'allocated_via_credit', 'needs_review'
    )),
  provider_settled_at timestamptz,
  raw_check jsonb NOT NULL DEFAULT '{}'::jsonb,
  ledger_payment_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, provider, transaction_nsu)
);

CREATE INDEX IF NOT EXISTS idx_hub_pay_provider_txn_intent
  ON public.hub_payment_provider_transactions (intent_id);
CREATE INDEX IF NOT EXISTS idx_hub_pay_provider_txn_accounting
  ON public.hub_payment_provider_transactions (clinic_id, accounting_status);

-- ---------------------------------------------------------------------------
-- Durable webhook inbox
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hub_payment_webhook_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid,
  provider text NOT NULL CHECK (provider IN ('infinitepay')),
  dedupe_key text NOT NULL,
  source text NOT NULL CHECK (source IN ('webhook', 'redirect', 'manual_verify', 'admin_reprocess')),
  event_type text,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'processing', 'processed', 'failed', 'dead')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 8,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  leased_until timestamptz,
  lease_owner text,
  last_error text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_hub_pay_webhook_inbox_poll
  ON public.hub_payment_webhook_inbox (status, next_attempt_at)
  WHERE status IN ('received', 'failed');

-- ---------------------------------------------------------------------------
-- Timeline events + exceptions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hub_payment_intent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  intent_id uuid REFERENCES public.hub_payment_intents(id) ON DELETE SET NULL,
  provider_transaction_id uuid
    REFERENCES public.hub_payment_provider_transactions(id) ON DELETE SET NULL,
  inbox_id uuid REFERENCES public.hub_payment_webhook_inbox(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  details_sanitized jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hub_payment_intent_events_intent
  ON public.hub_payment_intent_events (intent_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.hub_payment_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  intent_id uuid REFERENCES public.hub_payment_intents(id) ON DELETE SET NULL,
  provider_transaction_id uuid
    REFERENCES public.hub_payment_provider_transactions(id) ON DELETE SET NULL,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'resolved', 'ignored')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolution_action text,
  resolution_payment_id uuid,
  resolution_credit_movement_id uuid,
  resolution_notes text,
  resolved_by_user_id uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_payment_exceptions_resolve_requires_treatment CHECK (
    status <> 'resolved'
    OR resolution_payment_id IS NOT NULL
    OR resolution_credit_movement_id IS NOT NULL
    OR resolution_action IN ('mark_external_refund_done', 'writeoff_after_refund')
  )
);

CREATE INDEX IF NOT EXISTS idx_hub_payment_exceptions_open
  ON public.hub_payment_exceptions (clinic_id, status, created_at DESC);

ALTER TABLE public.hub_tutor_payment_provider_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_tutor_payment_provider_config_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_tutor_payment_provider_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_payment_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_payment_intent_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_payment_provider_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_payment_webhook_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_payment_intent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_payment_exceptions ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.hub_tutor_payment_provider_secrets IS
  'API keys cifradas (AES-GCM). Acesso somente service_role/backend; nunca expor em API/UI/logs.';
COMMENT ON TABLE public.hub_payment_provider_transactions IS
  'Verdade monetária confirmada via payment_check; independente da alocação no ledger.';
COMMENT ON TABLE public.hub_payment_webhook_inbox IS
  'Inbox durável: persistir antes do ACK; processamento assíncrono com retry.';

NOTIFY pgrst, 'reload schema';
