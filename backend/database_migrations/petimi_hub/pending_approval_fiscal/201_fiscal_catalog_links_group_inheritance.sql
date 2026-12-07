-- =============================================================================
-- 201_fiscal_catalog_links_group_inheritance.sql
-- G-02: herança explícita por grupo de serviço + emitente; modos specific/defer;
-- auditoria de vínculos; congelamento de origem/versão nas linhas do snapshot.
-- Não inventa códigos. Não abre Fatia 5 / produção.
-- =============================================================================

-- Prefixo: unique composto em hub_service_groups para FK tipada (clinic_id, id)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'hub_service_groups_clinic_id_id_key'
  ) THEN
    ALTER TABLE public.hub_service_groups
      ADD CONSTRAINT hub_service_groups_clinic_id_id_key UNIQUE (clinic_id, id);
  END IF;
END $$;

-- Emitente no link (escopo multi-CNPJ) — backfill a partir do perfil quando existir
ALTER TABLE public.fiscal_catalog_links
  ADD COLUMN IF NOT EXISTS fiscal_emitter_id uuid;

UPDATE public.fiscal_catalog_links l
SET fiscal_emitter_id = p.fiscal_emitter_id
FROM public.fiscal_tax_profiles p
WHERE l.fiscal_tax_profile_id = p.id
  AND l.clinic_id = p.clinic_id
  AND l.fiscal_emitter_id IS NULL;

-- Linhas sem perfil (ainda não existem) ficam para preenchimento obrigatório abaixo
-- Defaults de grupo e defer exigem emitter explícito na API; para NOT NULL:
-- remove órfãos impossíveis e exige emitter
DELETE FROM public.fiscal_catalog_links WHERE fiscal_emitter_id IS NULL;

ALTER TABLE public.fiscal_catalog_links
  ALTER COLUMN fiscal_emitter_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fiscal_catalog_links_emitter_fk'
  ) THEN
    ALTER TABLE public.fiscal_catalog_links
      ADD CONSTRAINT fiscal_catalog_links_emitter_fk
      FOREIGN KEY (clinic_id, fiscal_emitter_id)
      REFERENCES public.fiscal_emitters (clinic_id, id);
  END IF;
END $$;

-- Alvo estável de grupo (UUID), não slug mutável
ALTER TABLE public.fiscal_catalog_links
  ADD COLUMN IF NOT EXISTS hub_service_group_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fiscal_catalog_links_service_group_fk'
  ) THEN
    ALTER TABLE public.fiscal_catalog_links
      ADD CONSTRAINT fiscal_catalog_links_service_group_fk
      FOREIGN KEY (clinic_id, hub_service_group_id)
      REFERENCES public.hub_service_groups (clinic_id, id);
  END IF;
END $$;

-- Modo do vínculo de serviço: specific | defer
-- (herança = ausência de vínculo de serviço; default de grupo = hub_service_group_id)
ALTER TABLE public.fiscal_catalog_links
  ADD COLUMN IF NOT EXISTS binding_mode text NOT NULL DEFAULT 'specific';

ALTER TABLE public.fiscal_catalog_links
  DROP CONSTRAINT IF EXISTS fiscal_catalog_links_binding_mode_check;
ALTER TABLE public.fiscal_catalog_links
  ADD CONSTRAINT fiscal_catalog_links_binding_mode_check
  CHECK (binding_mode IN ('specific', 'defer'));

-- Perfil opcional somente em defer (bloqueia herança de propósito)
ALTER TABLE public.fiscal_catalog_links
  ALTER COLUMN fiscal_tax_profile_id DROP NOT NULL;

ALTER TABLE public.fiscal_catalog_links
  DROP CONSTRAINT IF EXISTS fiscal_catalog_links_profile_required_for_specific;
ALTER TABLE public.fiscal_catalog_links
  ADD CONSTRAINT fiscal_catalog_links_profile_required_for_specific
  CHECK (
    (
      binding_mode = 'defer'
      AND fiscal_tax_profile_id IS NULL
      AND hub_service_group_id IS NULL
      AND num_nonnulls(hub_service_type_id, hub_inventory_item_id) = 1
    )
    OR (binding_mode = 'specific' AND fiscal_tax_profile_id IS NOT NULL)
  );

-- Exatamente um alvo (agora com grupo)
ALTER TABLE public.fiscal_catalog_links
  DROP CONSTRAINT IF EXISTS fiscal_catalog_links_exactly_one_target;
ALTER TABLE public.fiscal_catalog_links
  ADD CONSTRAINT fiscal_catalog_links_exactly_one_target
  CHECK (
    num_nonnulls(
      hub_service_type_id,
      hub_inventory_item_id,
      fee_kind_code,
      hub_service_group_id
    ) = 1
  );

-- Grupo só como default specific (nunca defer)
ALTER TABLE public.fiscal_catalog_links
  DROP CONSTRAINT IF EXISTS fiscal_catalog_links_group_is_specific;
ALTER TABLE public.fiscal_catalog_links
  ADD CONSTRAINT fiscal_catalog_links_group_is_specific
  CHECK (
    hub_service_group_id IS NULL
    OR (binding_mode = 'specific' AND fiscal_tax_profile_id IS NOT NULL)
  );

-- Vigência do vínculo
ALTER TABLE public.fiscal_catalog_links
  ADD COLUMN IF NOT EXISTS effective_from timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.fiscal_catalog_links
  ADD COLUMN IF NOT EXISTS effective_until timestamptz;
ALTER TABLE public.fiscal_catalog_links
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid;
ALTER TABLE public.fiscal_catalog_links
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.fiscal_catalog_links
  DROP COLUMN IF EXISTS validity_period;
ALTER TABLE public.fiscal_catalog_links
  ADD COLUMN validity_period tstzrange
  GENERATED ALWAYS AS (
    tstzrange(effective_from, COALESCE(effective_until, 'infinity'::timestamptz), '[)')
  ) STORED;

-- Uniques por emitente (somente vínculo vigente: effective_until IS NULL).
-- Anti-sobreposição histórica fica nos EXCLUDE gist abaixo (sem now() no predicado).
DROP INDEX IF EXISTS public.uniq_fiscal_catalog_link_service;
DROP INDEX IF EXISTS public.uniq_fiscal_catalog_link_inventory;
DROP INDEX IF EXISTS public.uniq_fiscal_catalog_link_fee;
DROP INDEX IF EXISTS public.uniq_fiscal_catalog_link_service_emitter;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_catalog_link_service_emitter
  ON public.fiscal_catalog_links (clinic_id, fiscal_emitter_id, hub_service_type_id)
  WHERE hub_service_type_id IS NOT NULL AND effective_until IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_catalog_link_inventory_emitter
  ON public.fiscal_catalog_links (clinic_id, fiscal_emitter_id, hub_inventory_item_id)
  WHERE hub_inventory_item_id IS NOT NULL AND effective_until IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_catalog_link_fee_emitter
  ON public.fiscal_catalog_links (clinic_id, fiscal_emitter_id, fee_kind_code)
  WHERE fee_kind_code IS NOT NULL AND effective_until IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_catalog_link_group_emitter
  ON public.fiscal_catalog_links (clinic_id, fiscal_emitter_id, hub_service_group_id)
  WHERE hub_service_group_id IS NOT NULL AND effective_until IS NULL;

-- Anti-sobreposição de vigência para o mesmo alvo+emitente (requer btree_gist)
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE public.fiscal_catalog_links
  DROP CONSTRAINT IF EXISTS fiscal_catalog_links_service_no_overlap;
ALTER TABLE public.fiscal_catalog_links
  ADD CONSTRAINT fiscal_catalog_links_service_no_overlap
  EXCLUDE USING gist (
    clinic_id WITH =,
    fiscal_emitter_id WITH =,
    hub_service_type_id WITH =,
    validity_period WITH &&
  ) WHERE (hub_service_type_id IS NOT NULL);

ALTER TABLE public.fiscal_catalog_links
  DROP CONSTRAINT IF EXISTS fiscal_catalog_links_group_no_overlap;
ALTER TABLE public.fiscal_catalog_links
  ADD CONSTRAINT fiscal_catalog_links_group_no_overlap
  EXCLUDE USING gist (
    clinic_id WITH =,
    fiscal_emitter_id WITH =,
    hub_service_group_id WITH =,
    validity_period WITH &&
  ) WHERE (hub_service_group_id IS NOT NULL);

ALTER TABLE public.fiscal_catalog_links
  DROP CONSTRAINT IF EXISTS fiscal_catalog_links_inventory_no_overlap;
ALTER TABLE public.fiscal_catalog_links
  ADD CONSTRAINT fiscal_catalog_links_inventory_no_overlap
  EXCLUDE USING gist (
    clinic_id WITH =,
    fiscal_emitter_id WITH =,
    hub_inventory_item_id WITH =,
    validity_period WITH &&
  ) WHERE (hub_inventory_item_id IS NOT NULL);

COMMENT ON COLUMN public.fiscal_catalog_links.hub_service_group_id IS
  'Default tributário explícito por grupo+emitente. Não presume homogeneidade; só vale com perfil aprovado/vigente.';
COMMENT ON COLUMN public.fiscal_catalog_links.binding_mode IS
  'specific = perfil obrigatório; defer = bloqueia herança do grupo até configurar. Herança = ausência de vínculo de serviço.';

-- Auditoria de vínculos
CREATE TABLE IF NOT EXISTS public.fiscal_catalog_link_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  link_id uuid,
  action text NOT NULL CHECK (action IN ('created', 'updated', 'superseded', 'deleted')),
  actor_user_id uuid,
  before_row jsonb,
  after_row jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fiscal_catalog_link_events_clinic_created
  ON public.fiscal_catalog_link_events (clinic_id, created_at DESC);

ALTER TABLE public.fiscal_catalog_link_events ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.trg_fiscal_catalog_links_audit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.fiscal_catalog_link_events (clinic_id, link_id, action, after_row)
    VALUES (NEW.clinic_id, NEW.id, 'created', to_jsonb(NEW));
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO public.fiscal_catalog_link_events (clinic_id, link_id, action, before_row, after_row)
    VALUES (NEW.clinic_id, NEW.id, 'updated', to_jsonb(OLD), to_jsonb(NEW));
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.fiscal_catalog_link_events (clinic_id, link_id, action, before_row)
    VALUES (OLD.clinic_id, OLD.id, 'deleted', to_jsonb(OLD));
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_catalog_links_audit ON public.fiscal_catalog_links;
CREATE TRIGGER trg_fiscal_catalog_links_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.fiscal_catalog_links
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_catalog_links_audit();

-- Snapshot lines: origem + versão + códigos efetivos (imutáveis após freeze do pai)
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD COLUMN IF NOT EXISTS hub_service_type_id uuid;
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD COLUMN IF NOT EXISTS hub_inventory_item_id uuid;
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD COLUMN IF NOT EXISTS hub_service_group_id uuid;
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD COLUMN IF NOT EXISTS fiscal_tax_profile_id uuid;
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD COLUMN IF NOT EXISTS fiscal_tax_profile_version_id uuid;
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD COLUMN IF NOT EXISTS tax_resolution_origin text;
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD COLUMN IF NOT EXISTS tax_codes_json jsonb;

ALTER TABLE public.fiscal_allocation_snapshot_lines
  DROP CONSTRAINT IF EXISTS fiscal_allocation_snapshot_lines_origin_check;
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD CONSTRAINT fiscal_allocation_snapshot_lines_origin_check
  CHECK (
    tax_resolution_origin IS NULL
    OR tax_resolution_origin IN (
      'service_specific',
      'service_group_default',
      'inventory_item',
      'fee_kind',
      'manual_avulso'
    )
  );

COMMENT ON COLUMN public.fiscal_allocation_snapshot_lines.tax_resolution_origin IS
  'Origem congelada da resolução G-02 no momento da emissão. Sem fallback posterior.';
COMMENT ON COLUMN public.fiscal_allocation_snapshot_lines.tax_codes_json IS
  'Códigos tributários efetivamente usados (c_trib_nac/ncm/cfop/…); snapshot imutável.';
