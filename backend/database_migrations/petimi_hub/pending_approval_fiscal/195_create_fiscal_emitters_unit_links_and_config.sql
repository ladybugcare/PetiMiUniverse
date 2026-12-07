-- =============================================================================
-- 195_create_fiscal_emitters_unit_links_and_config.sql
-- DEV-FISCAL-001 / Fatia 3 — RASCUNHO PARA APROVAÇÃO (ADR-F02)
-- STATUS: NÃO APLICAR até aprovação formal. Numeração pós-194 (G-03).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------
-- Emitentes fiscais (estabelecimento)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fiscal_emitters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  legal_name text NOT NULL,
  trade_name text,
  cnpj char(14) NOT NULL,
  ie text,
  im text,
  tax_regime text NOT NULL CHECK (tax_regime IN ('simples_me_epp', 'simples_mei', 'normal', 'unknown')),
  crt smallint CHECK (crt IN (1, 2, 3, 4)),
  cnae_principal text,
  email text,
  phone text,
  address_street text,
  address_number text,
  address_district text,
  address_city text,
  address_uf char(2),
  address_cep char(8),
  address_cmun char(7),
  onboarding_status text NOT NULL DEFAULT 'draft'
    CHECK (onboarding_status IN (
      'draft', 'homologation_ready', 'homologation_validated', 'suspended'
    )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, id),
  UNIQUE (clinic_id, cnpj)
);

CREATE INDEX IF NOT EXISTS idx_fiscal_emitters_clinic
  ON public.fiscal_emitters (clinic_id);

COMMENT ON TABLE public.fiscal_emitters IS
  'Emitentes fiscais do Hub. onboarding_status NÃO autoriza tpAmb=1; ver fiscal_production_authorizations.';

-- ---------------------------------------------------------------------------
-- Vínculo temporal unidade → emitente (anti-sobreposição)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fiscal_unit_emitters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  fiscal_emitter_id uuid NOT NULL,
  effective_from timestamptz NOT NULL,
  effective_until timestamptz,
  validity_period tstzrange GENERATED ALWAYS AS (
    tstzrange(effective_from, COALESCE(effective_until, 'infinity'::timestamptz), '[)')
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by_user_id uuid,
  CONSTRAINT fiscal_unit_emitters_clinic_emitter_fk
    FOREIGN KEY (clinic_id, fiscal_emitter_id)
    REFERENCES public.fiscal_emitters (clinic_id, id),
  CONSTRAINT fiscal_unit_emitters_unit_fk
    FOREIGN KEY (unit_id) REFERENCES public.units (id),
  CONSTRAINT fiscal_unit_emitters_period_valid
    CHECK (effective_until IS NULL OR effective_until > effective_from),
  EXCLUDE USING gist (
    clinic_id WITH =,
    unit_id WITH =,
    validity_period WITH &&
  )
);

CREATE INDEX IF NOT EXISTS idx_fiscal_unit_emitters_lookup
  ON public.fiscal_unit_emitters (clinic_id, unit_id, effective_from DESC);

COMMENT ON TABLE public.fiscal_unit_emitters IS
  'Associação temporal unidade→emitente. EXCLUDE gist impede períodos sobrepostos (G-13 / ADR-F02).';

-- ---------------------------------------------------------------------------
-- Configurações versionadas do emitente
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fiscal_emitter_config_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  fiscal_emitter_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  environment text NOT NULL CHECK (environment IN ('homologation', 'production')),
  nfse_serie text,
  nfse_next_number bigint CHECK (nfse_next_number IS NULL OR nfse_next_number > 0),
  nfce_serie text,
  nfce_next_number bigint CHECK (nfce_next_number IS NULL OR nfce_next_number > 0),
  csc_id text,
  effective_from timestamptz NOT NULL,
  effective_until timestamptz,
  validity_period tstzrange GENERATED ALWAYS AS (
    tstzrange(effective_from, COALESCE(effective_until, 'infinity'::timestamptz), '[)')
  ) STORED,
  approval_status text NOT NULL DEFAULT 'draft'
    CHECK (approval_status IN ('draft', 'approved', 'superseded')),
  approved_by_user_id uuid,
  accountant_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_emitter_config_versions_emitter_fk
    FOREIGN KEY (clinic_id, fiscal_emitter_id)
    REFERENCES public.fiscal_emitters (clinic_id, id),
  UNIQUE (clinic_id, fiscal_emitter_id, environment, version_no)
);

-- Anti-sobreposição somente para versões aprovadas no mesmo ambiente
CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_emitter_config_approved_live
  ON public.fiscal_emitter_config_versions (clinic_id, fiscal_emitter_id, environment)
  WHERE approval_status = 'approved' AND effective_until IS NULL;

-- ---------------------------------------------------------------------------
-- Autorização efetiva de produção (separada da configuração)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fiscal_production_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  fiscal_emitter_id uuid NOT NULL,
  gate_gp_reference text NOT NULL,
  terms_version text NOT NULL,
  authorized_by_user_id uuid NOT NULL,
  second_approver_user_id uuid NOT NULL,
  authorized_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  CONSTRAINT fiscal_production_authorizations_emitter_fk
    FOREIGN KEY (clinic_id, fiscal_emitter_id)
    REFERENCES public.fiscal_emitters (clinic_id, id),
  CONSTRAINT fiscal_production_authorizations_dual_control
    CHECK (authorized_by_user_id <> second_approver_user_id)
);

COMMENT ON TABLE public.fiscal_production_authorizations IS
  'Autorização efetiva de tpAmb=1. Exige Gate GP + desbloqueio de código. Vazia na fundação.';

-- Isolamento multi-tenant (unidade deve pertencer à mesma clínica do vínculo)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'units_clinic_id_id_key'
  ) THEN
    ALTER TABLE public.units ADD CONSTRAINT units_clinic_id_id_key UNIQUE (clinic_id, id);
  END IF;
END $$;

ALTER TABLE public.fiscal_unit_emitters
  DROP CONSTRAINT IF EXISTS fiscal_unit_emitters_unit_clinic_fk;
ALTER TABLE public.fiscal_unit_emitters
  ADD CONSTRAINT fiscal_unit_emitters_unit_clinic_fk
  FOREIGN KEY (clinic_id, unit_id) REFERENCES public.units (clinic_id, id);

-- Anti-sobreposição de vigência para configs APROVADAS no mesmo ambiente
ALTER TABLE public.fiscal_emitter_config_versions
  DROP CONSTRAINT IF EXISTS fiscal_emitter_config_versions_approved_no_overlap;
ALTER TABLE public.fiscal_emitter_config_versions
  ADD CONSTRAINT fiscal_emitter_config_versions_approved_no_overlap
  EXCLUDE USING gist (
    clinic_id WITH =,
    fiscal_emitter_id WITH =,
    environment WITH =,
    validity_period WITH &&
  ) WHERE (approval_status = 'approved');

-- RLS fail-closed: sem policies para anon/authenticated → nega tudo.
-- service_role (API Hub) bypassa RLS no Supabase; toda autorização de negócio fica no backend.
ALTER TABLE public.fiscal_emitters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_unit_emitters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_emitter_config_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_production_authorizations ENABLE ROW LEVEL SECURITY;
