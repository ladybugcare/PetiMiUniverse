-- 213 — Propostas comerciais (Parceiros Fundadores / condições por item)
-- Aceite CADMIN aplica contratação base negociado (override_monthly_cents) + composição.
-- Não inicia cobrança MP automaticamente. Não amplia Recebe.

BEGIN;

CREATE TABLE IF NOT EXISTS public.hub_platform_commercial_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  version int NOT NULL DEFAULT 1,
  status text NOT NULL
    CHECK (status IN ('draft', 'sent', 'accepted', 'superseded', 'expired', 'withdrawn')),
  title text NOT NULL DEFAULT 'Proposta comercial',
  notes text NULL,
  created_by_user_id uuid NULL,
  sent_at timestamptz NULL,
  expires_at timestamptz NULL,
  accepted_at timestamptz NULL,
  accepted_by_user_id uuid NULL,
  financial_authorization_at timestamptz NULL,
  resulting_snapshot_id uuid NULL,
  supersedes_proposal_id uuid NULL REFERENCES public.hub_platform_commercial_proposals(id),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, version)
);

CREATE INDEX IF NOT EXISTS idx_hub_commercial_proposals_clinic_status
  ON public.hub_platform_commercial_proposals (clinic_id, status);

CREATE TABLE IF NOT EXISTS public.hub_platform_commercial_proposal_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES public.hub_platform_commercial_proposals(id) ON DELETE CASCADE,
  item_kind text NOT NULL
    CHECK (item_kind IN ('plan_base', 'module', 'extension', 'capacity_user', 'capacity_unit', 'other')),
  item_key text NOT NULL,
  display_name text NOT NULL,
  included boolean NOT NULL DEFAULT true,
  quantity int NOT NULL DEFAULT 1 CHECK (quantity >= 0),
  unit_price_cents int NULL CHECK (unit_price_cents IS NULL OR unit_price_cents >= 0),
  is_gratuity boolean NOT NULL DEFAULT false,
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hub_commercial_proposal_items_proposal
  ON public.hub_platform_commercial_proposal_items (proposal_id, sort_order);

ALTER TABLE public.hub_platform_commercial_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_platform_commercial_proposal_items ENABLE ROW LEVEL SECURITY;

COMMIT;
