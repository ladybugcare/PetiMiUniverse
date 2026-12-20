-- Petmi Recebe — canal presencial InfiniteTap (MVP assistido).
-- Pré-requisitos: 203 payment core, 204 allocate.
-- Não cria domínio financeiro novo. Baixa automática Tap fica fora deste MVP.

-- Canal do intent
ALTER TABLE public.hub_payment_intents
  DROP CONSTRAINT IF EXISTS hub_payment_intents_channel_check;
ALTER TABLE public.hub_payment_intents
  ADD CONSTRAINT hub_payment_intents_channel_check
  CHECK (channel IN ('checkout_link', 'infinite_tap'));

-- Transação Tap não tem slug de fatura do Checkout Integrado
ALTER TABLE public.hub_payment_provider_transactions
  ALTER COLUMN slug DROP NOT NULL;

ALTER TABLE public.hub_payment_provider_transactions
  DROP CONSTRAINT IF EXISTS hub_payment_provider_transactions_capture_method_check;
ALTER TABLE public.hub_payment_provider_transactions
  ADD CONSTRAINT hub_payment_provider_transactions_capture_method_check
  CHECK (capture_method IS NULL OR capture_method IN ('pix', 'credit_card', 'debit_card'));

ALTER TABLE public.hub_payment_provider_transactions
  DROP CONSTRAINT IF EXISTS hub_pay_txn_slug_required_for_checkout;
ALTER TABLE public.hub_payment_provider_transactions
  ADD CONSTRAINT hub_pay_txn_slug_required_for_checkout
  CHECK (slug IS NOT NULL OR intent_id IS NOT NULL);

-- Inbox: sinais Tap não passam por payment_check
ALTER TABLE public.hub_payment_webhook_inbox
  DROP CONSTRAINT IF EXISTS hub_payment_webhook_inbox_source_check;
ALTER TABLE public.hub_payment_webhook_inbox
  ADD CONSTRAINT hub_payment_webhook_inbox_source_check
  CHECK (source IN (
    'webhook', 'redirect', 'manual_verify', 'admin_reprocess',
    'tap_return', 'tap_manual_confirm'
  ));

CREATE TABLE IF NOT EXISTS public.hub_payment_tap_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  unit_id uuid REFERENCES public.units(id) ON DELETE SET NULL,
  intent_id uuid NOT NULL REFERENCES public.hub_payment_intents(id) ON DELETE CASCADE,
  created_by_user_id uuid,
  claimed_by_user_id uuid,
  token_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'returned', 'expired', 'cancelled')),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  return_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_payment_tap_handoffs_token_hash_unique UNIQUE (token_hash)
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_payment_tap_handoffs_active_intent
  ON public.hub_payment_tap_handoffs (intent_id)
  WHERE status IN ('pending', 'claimed');

CREATE INDEX IF NOT EXISTS idx_hub_payment_tap_handoffs_clinic
  ON public.hub_payment_tap_handoffs (clinic_id, created_at DESC);

ALTER TABLE public.hub_payment_tap_handoffs ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.hub_payment_tap_handoffs IS
  'Handoff cross-device InfiniteTap. Token opaco só em hash; QR aponta para HTTPS do Hub. Acesso somente service_role/backend.';
COMMENT ON COLUMN public.hub_payment_provider_transactions.slug IS
  'Slug da fatura Checkout Integrado. Nulo no canal InfiniteTap (MVP assistido).';

NOTIFY pgrst, 'reload schema';
