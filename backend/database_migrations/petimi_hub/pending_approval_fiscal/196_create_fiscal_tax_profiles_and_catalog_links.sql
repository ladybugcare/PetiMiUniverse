-- =============================================================================
-- 196_create_fiscal_tax_profiles_and_catalog_links.sql
-- DEV-FISCAL-001 / Fatia 3 — RASCUNHO PARA APROVAÇÃO (ADR-F02 / G-02 / G-05)
-- STATUS: NÃO APLICAR até aprovação formal.
-- =============================================================================

-- Pré-requisito para FKs compostas (clinic_id, id) — idempotente e sem impacto comportamental
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'hub_guardians_clinic_id_id_key'
  ) THEN
    ALTER TABLE public.hub_guardians ADD CONSTRAINT hub_guardians_clinic_id_id_key UNIQUE (clinic_id, id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'hub_service_types_clinic_id_id_key'
  ) THEN
    ALTER TABLE public.hub_service_types ADD CONSTRAINT hub_service_types_clinic_id_id_key UNIQUE (clinic_id, id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'hub_inventory_items_clinic_id_id_key'
  ) THEN
    ALTER TABLE public.hub_inventory_items ADD CONSTRAINT hub_inventory_items_clinic_id_id_key UNIQUE (clinic_id, id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.fiscal_tax_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  fiscal_emitter_id uuid NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  profile_kind text NOT NULL
    CHECK (profile_kind IN ('service', 'product', 'clinical_consumption', 'fee')),
  target_model text NOT NULL
    CHECK (target_model IN ('nfse', 'nfce', 'external_nfe55')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_tax_profiles_emitter_fk
    FOREIGN KEY (clinic_id, fiscal_emitter_id)
    REFERENCES public.fiscal_emitters (clinic_id, id),
  UNIQUE (clinic_id, id),
  UNIQUE (clinic_id, fiscal_emitter_id, code)
);

CREATE TABLE IF NOT EXISTS public.fiscal_tax_profile_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  fiscal_tax_profile_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  effective_from timestamptz NOT NULL,
  effective_until timestamptz,
  validity_period tstzrange GENERATED ALWAYS AS (
    tstzrange(effective_from, COALESCE(effective_until, 'infinity'::timestamptz), '[)')
  ) STORED,
  approval_status text NOT NULL DEFAULT 'draft'
    CHECK (approval_status IN ('draft', 'approved', 'superseded')),
  approved_by_user_id uuid,
  accountant_reference text,
  -- Códigos tributários só preenchidos quando aprovados; nunca inventar placeholders em produção
  c_trib_nac text,
  c_trib_mun text,
  nbs text,
  ncm text,
  cest text,
  cfop text,
  csosn text,
  pis_cst text,
  cofins_cst text,
  ibs_cbs_json jsonb,
  has_valid_tax_codes boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_tax_profile_versions_profile_fk
    FOREIGN KEY (clinic_id, fiscal_tax_profile_id)
    REFERENCES public.fiscal_tax_profiles (clinic_id, id),
  UNIQUE (clinic_id, fiscal_tax_profile_id, version_no),
  CONSTRAINT fiscal_tax_profile_versions_codes_gate
    CHECK (
      (approval_status = 'approved' AND has_valid_tax_codes = true)
      OR (has_valid_tax_codes = false)
    )
);

COMMENT ON TABLE public.fiscal_tax_profile_versions IS
  'Perfis fiscais versionados. Regras pendentes de parecer contábil permanecem draft/has_valid_tax_codes=false.';

-- Links tipados (sem polimorfismo frouxo) — exatamente um alvo
CREATE TABLE IF NOT EXISTS public.fiscal_catalog_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  fiscal_tax_profile_id uuid NOT NULL,
  hub_service_type_id uuid,
  hub_inventory_item_id uuid,
  fee_kind_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_catalog_links_profile_fk
    FOREIGN KEY (clinic_id, fiscal_tax_profile_id)
    REFERENCES public.fiscal_tax_profiles (clinic_id, id),
  CONSTRAINT fiscal_catalog_links_service_fk
    FOREIGN KEY (clinic_id, hub_service_type_id)
    REFERENCES public.hub_service_types (clinic_id, id),
  CONSTRAINT fiscal_catalog_links_inventory_fk
    FOREIGN KEY (clinic_id, hub_inventory_item_id)
    REFERENCES public.hub_inventory_items (clinic_id, id),
  CONSTRAINT fiscal_catalog_links_exactly_one_target
    CHECK (
      num_nonnulls(hub_service_type_id, hub_inventory_item_id, fee_kind_code) = 1
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_catalog_link_service
  ON public.fiscal_catalog_links (clinic_id, hub_service_type_id)
  WHERE hub_service_type_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_catalog_link_inventory
  ON public.fiscal_catalog_links (clinic_id, hub_inventory_item_id)
  WHERE hub_inventory_item_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_catalog_link_fee
  ON public.fiscal_catalog_links (clinic_id, fee_kind_code)
  WHERE fee_kind_code IS NOT NULL;

-- Extensão fiscal 1:1 de tutores (G-09)
CREATE TABLE IF NOT EXISTS public.fiscal_guardian_profiles (
  clinic_id uuid NOT NULL,
  guardian_id uuid NOT NULL,
  cmun char(7),
  ie text,
  ind_ie_dest smallint CHECK (ind_ie_dest IN (1, 2, 9)),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, guardian_id),
  CONSTRAINT fiscal_guardian_profiles_guardian_fk
    FOREIGN KEY (clinic_id, guardian_id)
    REFERENCES public.hub_guardians (clinic_id, id)
);

-- Anti-sobreposição de vigência para versões APROVADAS do mesmo perfil
ALTER TABLE public.fiscal_tax_profile_versions
  DROP CONSTRAINT IF EXISTS fiscal_tax_profile_versions_approved_no_overlap;
ALTER TABLE public.fiscal_tax_profile_versions
  ADD CONSTRAINT fiscal_tax_profile_versions_approved_no_overlap
  EXCLUDE USING gist (
    clinic_id WITH =,
    fiscal_tax_profile_id WITH =,
    validity_period WITH &&
  ) WHERE (approval_status = 'approved');

-- RLS fail-closed (sem policies → nega anon/authenticated; service_role bypassa)
ALTER TABLE public.fiscal_tax_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_tax_profile_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_catalog_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_guardian_profiles ENABLE ROW LEVEL SECURITY;
