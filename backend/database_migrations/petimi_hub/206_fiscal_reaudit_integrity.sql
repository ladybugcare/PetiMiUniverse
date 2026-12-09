-- =============================================================================
-- 206_fiscal_reaudit_integrity.sql
-- DEV-FISCAL-001 — correções P0 da reauditoria independente (SHA 704da808).
--
-- Somente schema + funções. NÃO altera linhas históricas (sem UPDATE/DELETE de dados):
-- documentos, eventos e artefatos existentes permanecem como estão; as travas novas
-- valem para gravações a partir desta migration.
--
-- Escopo:
--  1. Domínios de status (documento / outbox) alinhados ao contrato.
--  2. Configuração tributária aprovada do emitente (regime SN, regEspTrib, totTrib).
--  3. Parâmetros de ISS por versão de perfil + validação de formato na aprovação.
--  4. Vínculo de catálogo: perfil do MESMO emitente (FK composta) e modelo compatível.
--  5. Numeração durável por emitente/ambiente/modelo/série (sem relógio).
--  6. Pedido de emissão idempotente (request_key) com identidade por documento.
--  7. Lease de outbox por job + clínica (remove o lease global FIFO).
--  8. Resultado de transmissão (tentativas, rejeição real, UNKNOWN) atômico.
--  9. Eventos governamentais persistidos com XML original.
-- 10. Imutabilidade de artefatos, tentativas, eventos e identidade de documentos.
-- 11. Troca/encerramento de vínculo unidade→emitente e lote atômico de vínculos.
-- 12. View de leitura com unidade, valores, tomador e status de exibição.
-- Gate 0, tpAmb=1, NFC-e live e Fatia 5 permanecem bloqueados.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- -----------------------------------------------------------------------------
-- 1. Domínios de status
-- -----------------------------------------------------------------------------
ALTER TABLE public.fiscal_documents
  DROP CONSTRAINT IF EXISTS fiscal_documents_legal_status_check;
ALTER TABLE public.fiscal_documents
  ADD CONSTRAINT fiscal_documents_legal_status_check CHECK (legal_status IN (
    'draft', 'prepared', 'authorized', 'rejected', 'denied', 'contingency_issued',
    'cancelled', 'superseded', 'externally_validated'
  ));

ALTER TABLE public.fiscal_documents
  DROP CONSTRAINT IF EXISTS fiscal_documents_transmission_status_check;
ALTER TABLE public.fiscal_documents
  ADD CONSTRAINT fiscal_documents_transmission_status_check CHECK (transmission_status IN (
    'not_started', 'queued', 'signing', 'transmitting', 'succeeded', 'failed_transient',
    'failed_permanent', 'unknown_outcome', 'contingency_pending_sync'
  ));

ALTER TABLE public.fiscal_documents
  DROP CONSTRAINT IF EXISTS fiscal_documents_event_status_check;
ALTER TABLE public.fiscal_documents
  ADD CONSTRAINT fiscal_documents_event_status_check CHECK (event_status IN (
    'none', 'cancel_queued', 'cancel_transmitting', 'cancel_unknown', 'cancel_authorized',
    'cancel_rejected', 'substitute_queued', 'substitute_transmitting', 'substitute_unknown',
    'substitute_authorized', 'substitute_rejected', 'inutilizacao_queued',
    'inutilizacao_authorized', 'inutilizacao_rejected'
  ));

ALTER TABLE public.fiscal_outbox_jobs
  DROP CONSTRAINT IF EXISTS fiscal_outbox_jobs_status_check;
ALTER TABLE public.fiscal_outbox_jobs
  ADD CONSTRAINT fiscal_outbox_jobs_status_check CHECK (status IN (
    'pending', 'leased', 'succeeded', 'failed_transient', 'failed_permanent', 'cancelled'
  ));

-- -----------------------------------------------------------------------------
-- 2. Configuração tributária aprovada do emitente (NFS-e)
-- -----------------------------------------------------------------------------
ALTER TABLE public.fiscal_emitter_config_versions
  ADD COLUMN IF NOT EXISTS nfse_op_simp_nac smallint,
  ADD COLUMN IF NOT EXISTS nfse_reg_ap_trib_sn smallint,
  ADD COLUMN IF NOT EXISTS nfse_reg_esp_trib smallint,
  ADD COLUMN IF NOT EXISTS nfse_tot_trib_mode text,
  ADD COLUMN IF NOT EXISTS nfse_p_tot_trib_sn numeric(4, 2),
  ADD COLUMN IF NOT EXISTS nfse_p_tot_trib_fed numeric(5, 2),
  ADD COLUMN IF NOT EXISTS nfse_p_tot_trib_est numeric(5, 2),
  ADD COLUMN IF NOT EXISTS nfse_p_tot_trib_mun numeric(5, 2),
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

ALTER TABLE public.fiscal_emitter_config_versions
  DROP CONSTRAINT IF EXISTS fiscal_emitter_config_nfse_domains;
ALTER TABLE public.fiscal_emitter_config_versions
  ADD CONSTRAINT fiscal_emitter_config_nfse_domains CHECK (
    (nfse_op_simp_nac IS NULL OR nfse_op_simp_nac IN (1, 2, 3))
    AND (nfse_reg_ap_trib_sn IS NULL OR nfse_reg_ap_trib_sn IN (1, 2, 3))
    AND (nfse_reg_esp_trib IS NULL OR nfse_reg_esp_trib IN (0, 1, 2, 3, 4, 5, 6, 9))
    AND (nfse_tot_trib_mode IS NULL
         OR nfse_tot_trib_mode IN ('p_tot_trib_sn', 'p_tot_trib', 'ind_tot_trib_zero'))
    AND (nfse_p_tot_trib_sn IS NULL OR nfse_p_tot_trib_sn BETWEEN 0 AND 99.99)
    AND (nfse_p_tot_trib_fed IS NULL OR nfse_p_tot_trib_fed BETWEEN 0 AND 100)
    AND (nfse_p_tot_trib_est IS NULL OR nfse_p_tot_trib_est BETWEEN 0 AND 100)
    AND (nfse_p_tot_trib_mun IS NULL OR nfse_p_tot_trib_mun BETWEEN 0 AND 100)
  );

COMMENT ON COLUMN public.fiscal_emitter_config_versions.nfse_op_simp_nac IS
  'regTrib/opSimpNac da DPS: 1 não optante, 2 MEI, 3 ME/EPP. Deve bater com fiscal_emitters.tax_regime na aprovação.';
COMMENT ON COLUMN public.fiscal_emitter_config_versions.nfse_tot_trib_mode IS
  'Como informar totTrib: p_tot_trib_sn (ME/EPP), p_tot_trib (não optante, fed/est/mun), ind_tot_trib_zero (MEI). Regras E0710/E0712/E0713.';

-- Consistência de regime exigida apenas na APROVAÇÃO (rascunho pode estar incompleto).
CREATE OR REPLACE FUNCTION public.trg_fiscal_emitter_config_approval_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_regime text;
  v_expected smallint;
  v_problems text[] := ARRAY[]::text[];
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.approval_status = 'approved' THEN
    -- Versão aprovada é imutável: só pode ser encerrada (effective_until) / superseded.
    IF NEW.approval_status NOT IN ('approved', 'superseded')
       OR (NEW.nfse_op_simp_nac, NEW.nfse_reg_ap_trib_sn, NEW.nfse_reg_esp_trib,
           NEW.nfse_tot_trib_mode, NEW.nfse_p_tot_trib_sn, NEW.nfse_p_tot_trib_fed,
           NEW.nfse_p_tot_trib_est, NEW.nfse_p_tot_trib_mun, NEW.nfse_serie,
           NEW.nfse_next_number, NEW.nfce_serie, NEW.nfce_next_number, NEW.csc_id,
           NEW.environment, NEW.fiscal_emitter_id, NEW.clinic_id, NEW.effective_from)
          IS DISTINCT FROM
          (OLD.nfse_op_simp_nac, OLD.nfse_reg_ap_trib_sn, OLD.nfse_reg_esp_trib,
           OLD.nfse_tot_trib_mode, OLD.nfse_p_tot_trib_sn, OLD.nfse_p_tot_trib_fed,
           OLD.nfse_p_tot_trib_est, OLD.nfse_p_tot_trib_mun, OLD.nfse_serie,
           OLD.nfse_next_number, OLD.nfce_serie, OLD.nfce_next_number, OLD.csc_id,
           OLD.environment, OLD.fiscal_emitter_id, OLD.clinic_id, OLD.effective_from)
    THEN
      RAISE EXCEPTION 'FISCAL_CONFIG_APPROVED_IMMUTABLE: crie nova versão em vez de editar a aprovada'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.approval_status = 'superseded' THEN
    RAISE EXCEPTION 'FISCAL_CONFIG_SUPERSEDED_IMMUTABLE' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.approval_status <> 'approved' THEN
    RETURN NEW;
  END IF;

  IF NEW.environment IS DISTINCT FROM 'homologation' THEN
    RAISE EXCEPTION 'FISCAL_HOMOLOG_ONLY: configuração de produção bloqueada nesta fase'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT tax_regime INTO v_regime
  FROM public.fiscal_emitters
  WHERE clinic_id = NEW.clinic_id AND id = NEW.fiscal_emitter_id;

  v_expected := CASE v_regime
    WHEN 'normal' THEN 1
    WHEN 'simples_mei' THEN 2
    WHEN 'simples_me_epp' THEN 3
    ELSE NULL
  END;

  IF v_expected IS NULL THEN
    v_problems := array_append(v_problems, 'regime tributário do emitente desconhecido (cadastre o regime antes de aprovar)');
  ELSIF NEW.nfse_op_simp_nac IS DISTINCT FROM v_expected THEN
    v_problems := array_append(v_problems, format('opSimpNac=%s não corresponde ao regime %s do emitente', NEW.nfse_op_simp_nac, v_regime));
  END IF;

  IF NEW.nfse_serie IS NULL OR NEW.nfse_serie !~ '^[0-9]{1,5}$' THEN
    v_problems := array_append(v_problems, 'série da DPS ausente ou inválida');
  END IF;
  IF NEW.nfse_reg_esp_trib IS NULL THEN
    v_problems := array_append(v_problems, 'regime especial de tributação (regEspTrib) não informado');
  END IF;

  IF NEW.nfse_op_simp_nac = 3 THEN
    IF NEW.nfse_reg_ap_trib_sn IS NULL THEN
      v_problems := array_append(v_problems, 'regime de apuração do Simples (regApTribSN) obrigatório para ME/EPP');
    END IF;
    IF NEW.nfse_tot_trib_mode IS DISTINCT FROM 'p_tot_trib_sn' OR NEW.nfse_p_tot_trib_sn IS NULL THEN
      v_problems := array_append(v_problems, 'ME/EPP exige pTotTribSN aprovado (E0712)');
    END IF;
  ELSIF NEW.nfse_op_simp_nac = 2 THEN
    IF NEW.nfse_reg_ap_trib_sn IS NOT NULL THEN
      v_problems := array_append(v_problems, 'regApTribSN só se aplica a ME/EPP');
    END IF;
    IF NEW.nfse_tot_trib_mode NOT IN ('ind_tot_trib_zero', 'p_tot_trib') OR NEW.nfse_tot_trib_mode IS NULL THEN
      v_problems := array_append(v_problems, 'MEI não aceita pTotTribSN (E0710)');
    END IF;
  ELSIF NEW.nfse_op_simp_nac = 1 THEN
    IF NEW.nfse_reg_ap_trib_sn IS NOT NULL THEN
      v_problems := array_append(v_problems, 'regApTribSN só se aplica a ME/EPP');
    END IF;
    IF NEW.nfse_tot_trib_mode IS DISTINCT FROM 'p_tot_trib' THEN
      v_problems := array_append(v_problems, 'não optante exige pTotTrib federal/estadual/municipal (E0713)');
    END IF;
  END IF;

  IF NEW.nfse_tot_trib_mode = 'p_tot_trib'
     AND (NEW.nfse_p_tot_trib_fed IS NULL OR NEW.nfse_p_tot_trib_est IS NULL OR NEW.nfse_p_tot_trib_mun IS NULL) THEN
    v_problems := array_append(v_problems, 'pTotTrib exige percentuais federal, estadual e municipal');
  END IF;

  IF array_length(v_problems, 1) > 0 THEN
    RAISE EXCEPTION 'FISCAL_CONFIG_NOT_APPROVABLE: %', array_to_string(v_problems, '; ')
      USING ERRCODE = 'check_violation';
  END IF;

  NEW.approved_at := COALESCE(NEW.approved_at, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_emitter_config_approval_guard ON public.fiscal_emitter_config_versions;
CREATE TRIGGER trg_fiscal_emitter_config_approval_guard
  BEFORE INSERT OR UPDATE ON public.fiscal_emitter_config_versions
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_emitter_config_approval_guard();

-- -----------------------------------------------------------------------------
-- 3. ISS por versão de perfil + validação de formato na aprovação
-- -----------------------------------------------------------------------------
ALTER TABLE public.fiscal_tax_profile_versions
  ADD COLUMN IF NOT EXISTS iss_trib_issqn smallint,
  ADD COLUMN IF NOT EXISTS iss_tp_ret_issqn smallint,
  ADD COLUMN IF NOT EXISTS iss_p_aliq numeric(5, 2),
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

ALTER TABLE public.fiscal_tax_profile_versions
  DROP CONSTRAINT IF EXISTS fiscal_tax_profile_versions_iss_domains;
ALTER TABLE public.fiscal_tax_profile_versions
  ADD CONSTRAINT fiscal_tax_profile_versions_iss_domains CHECK (
    (iss_trib_issqn IS NULL OR iss_trib_issqn IN (1, 2, 3, 4))
    AND (iss_tp_ret_issqn IS NULL OR iss_tp_ret_issqn IN (1, 2, 3))
    AND (iss_p_aliq IS NULL OR (iss_p_aliq > 0 AND iss_p_aliq <= 5))
  );

COMMENT ON COLUMN public.fiscal_tax_profile_versions.iss_trib_issqn IS
  'tribISSQN: 1 tributável, 2 imunidade, 3 exportação, 4 não incidência.';
COMMENT ON COLUMN public.fiscal_tax_profile_versions.iss_tp_ret_issqn IS
  'tpRetISSQN: 1 não retido, 2 retido pelo tomador, 3 retido pelo intermediário.';
COMMENT ON COLUMN public.fiscal_tax_profile_versions.iss_p_aliq IS
  'pAliq do ISS (%) aprovado. Nulo = não informar (parametrização municipal); obrigatório se houver retenção no Simples.';

CREATE OR REPLACE FUNCTION public.trg_fiscal_tax_profile_version_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_model text;
  v_problems text[] := ARRAY[]::text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.approval_status <> 'draft' THEN
      RAISE EXCEPTION 'FISCAL_PROFILE_VERSION_IMMUTABLE: versão % não pode ser removida', OLD.approval_status
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.approval_status IN ('approved', 'superseded') THEN
    IF (NEW.c_trib_nac, NEW.c_trib_mun, NEW.nbs, NEW.ncm, NEW.cest, NEW.cfop, NEW.csosn,
        NEW.pis_cst, NEW.cofins_cst, NEW.ibs_cbs_json, NEW.iss_trib_issqn, NEW.iss_tp_ret_issqn,
        NEW.iss_p_aliq, NEW.fiscal_tax_profile_id, NEW.clinic_id, NEW.version_no, NEW.effective_from)
       IS DISTINCT FROM
       (OLD.c_trib_nac, OLD.c_trib_mun, OLD.nbs, OLD.ncm, OLD.cest, OLD.cfop, OLD.csosn,
        OLD.pis_cst, OLD.cofins_cst, OLD.ibs_cbs_json, OLD.iss_trib_issqn, OLD.iss_tp_ret_issqn,
        OLD.iss_p_aliq, OLD.fiscal_tax_profile_id, OLD.clinic_id, OLD.version_no, OLD.effective_from)
    THEN
      RAISE EXCEPTION 'FISCAL_PROFILE_VERSION_IMMUTABLE: códigos de versão liberada não mudam; crie nova versão'
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.approval_status = 'superseded' AND NEW.approval_status <> 'superseded' THEN
      RAISE EXCEPTION 'FISCAL_PROFILE_VERSION_IMMUTABLE: versão superseded não volta a vigorar'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.approval_status <> 'approved' THEN
    RETURN NEW;
  END IF;

  SELECT target_model INTO v_model
  FROM public.fiscal_tax_profiles
  WHERE clinic_id = NEW.clinic_id AND id = NEW.fiscal_tax_profile_id;

  IF v_model = 'nfse' THEN
    IF NEW.c_trib_nac IS NULL OR NEW.c_trib_nac !~ '^[0-9]{6}$' THEN
      v_problems := array_append(v_problems, 'cTribNac deve ter 6 dígitos (item+subitem+desdobro da LC 116)');
    END IF;
    IF NEW.c_trib_mun IS NOT NULL AND NEW.c_trib_mun !~ '^[0-9]{3}$' THEN
      v_problems := array_append(v_problems, 'cTribMun deve ter 3 dígitos');
    END IF;
    IF NEW.nbs IS NOT NULL AND NEW.nbs !~ '^[0-9]{9}$' THEN
      v_problems := array_append(v_problems, 'NBS deve ter 9 dígitos');
    END IF;
    IF NEW.iss_trib_issqn IS NULL THEN
      v_problems := array_append(v_problems, 'tributação do ISSQN (tribISSQN) não informada');
    END IF;
    IF NEW.iss_tp_ret_issqn IS NULL THEN
      v_problems := array_append(v_problems, 'retenção do ISSQN (tpRetISSQN) não informada');
    END IF;
  ELSIF v_model IN ('nfce', 'external_nfe55') THEN
    IF NEW.ncm IS NULL OR NEW.ncm !~ '^[0-9]{8}$' THEN
      v_problems := array_append(v_problems, 'NCM deve ter 8 dígitos');
    END IF;
    IF NEW.cfop IS NULL OR NEW.cfop !~ '^[5-7][0-9]{3}$' THEN
      v_problems := array_append(v_problems, 'CFOP de saída deve ter 4 dígitos iniciando em 5, 6 ou 7');
    END IF;
    IF NEW.cest IS NOT NULL AND NEW.cest !~ '^[0-9]{7}$' THEN
      v_problems := array_append(v_problems, 'CEST deve ter 7 dígitos');
    END IF;
    IF NEW.csosn IS NOT NULL AND NEW.csosn !~ '^[0-9]{3}$' THEN
      v_problems := array_append(v_problems, 'CSOSN deve ter 3 dígitos');
    END IF;
  ELSE
    v_problems := array_append(v_problems, 'perfil tributário sem modelo conhecido');
  END IF;
  IF NEW.pis_cst IS NOT NULL AND NEW.pis_cst !~ '^[0-9]{2}$' THEN
    v_problems := array_append(v_problems, 'CST PIS deve ter 2 dígitos');
  END IF;
  IF NEW.cofins_cst IS NOT NULL AND NEW.cofins_cst !~ '^[0-9]{2}$' THEN
    v_problems := array_append(v_problems, 'CST COFINS deve ter 2 dígitos');
  END IF;

  IF array_length(v_problems, 1) > 0 THEN
    RAISE EXCEPTION 'FISCAL_TAX_CODES_INVALID: %', array_to_string(v_problems, '; ')
      USING ERRCODE = 'check_violation';
  END IF;

  NEW.approved_at := COALESCE(NEW.approved_at, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_tax_profile_version_guard ON public.fiscal_tax_profile_versions;
CREATE TRIGGER trg_fiscal_tax_profile_version_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.fiscal_tax_profile_versions
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_tax_profile_version_guard();

-- -----------------------------------------------------------------------------
-- 4. Vínculo de catálogo: mesmo emitente + modelo compatível
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fiscal_tax_profiles_clinic_emitter_id_key'
  ) THEN
    ALTER TABLE public.fiscal_tax_profiles
      ADD CONSTRAINT fiscal_tax_profiles_clinic_emitter_id_key UNIQUE (clinic_id, fiscal_emitter_id, id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fiscal_catalog_links_profile_same_emitter_fk'
  ) THEN
    -- MATCH SIMPLE: vínculos defer (perfil nulo) não são verificados.
    ALTER TABLE public.fiscal_catalog_links
      ADD CONSTRAINT fiscal_catalog_links_profile_same_emitter_fk
      FOREIGN KEY (clinic_id, fiscal_emitter_id, fiscal_tax_profile_id)
      REFERENCES public.fiscal_tax_profiles (clinic_id, fiscal_emitter_id, id);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.trg_fiscal_catalog_links_model_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_model text;
  v_kind text;
BEGIN
  IF NEW.fiscal_tax_profile_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT target_model, profile_kind INTO v_model, v_kind
  FROM public.fiscal_tax_profiles
  WHERE clinic_id = NEW.clinic_id AND id = NEW.fiscal_tax_profile_id;

  IF (NEW.hub_service_type_id IS NOT NULL OR NEW.hub_service_group_id IS NOT NULL)
     AND (v_model IS DISTINCT FROM 'nfse' OR v_kind NOT IN ('service', 'fee')) THEN
    RAISE EXCEPTION 'FISCAL_LINK_MODEL_MISMATCH: serviço/grupo exige perfil de serviço NFS-e (perfil é %/%)', v_model, v_kind
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.hub_inventory_item_id IS NOT NULL
     AND (v_model NOT IN ('nfce', 'external_nfe55') OR v_kind NOT IN ('product', 'clinical_consumption')) THEN
    RAISE EXCEPTION 'FISCAL_LINK_MODEL_MISMATCH: produto exige perfil de produto NFC-e/NF-e (perfil é %/%)', v_model, v_kind
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_catalog_links_model_guard ON public.fiscal_catalog_links;
CREATE TRIGGER trg_fiscal_catalog_links_model_guard
  BEFORE INSERT OR UPDATE OF fiscal_tax_profile_id, hub_service_type_id, hub_inventory_item_id,
    hub_service_group_id, fee_kind_code
  ON public.fiscal_catalog_links
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_catalog_links_model_guard();

-- Perfil com vínculo vigente não troca de modelo/natureza.
CREATE OR REPLACE FUNCTION public.trg_fiscal_tax_profiles_model_lock()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.target_model, NEW.profile_kind) IS DISTINCT FROM (OLD.target_model, OLD.profile_kind)
     AND EXISTS (
       SELECT 1 FROM public.fiscal_catalog_links l
       WHERE l.clinic_id = OLD.clinic_id AND l.fiscal_tax_profile_id = OLD.id
     ) THEN
    RAISE EXCEPTION 'FISCAL_PROFILE_MODEL_LOCKED: perfil com vínculos não muda de modelo'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_tax_profiles_model_lock ON public.fiscal_tax_profiles;
CREATE TRIGGER trg_fiscal_tax_profiles_model_lock
  BEFORE UPDATE ON public.fiscal_tax_profiles
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_tax_profiles_model_lock();

-- -----------------------------------------------------------------------------
-- 5. Numeração durável
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fiscal_numbering_sequences (
  clinic_id uuid NOT NULL,
  fiscal_emitter_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment IN ('homologation', 'production')),
  model text NOT NULL CHECK (model IN ('nfse', 'nfce', 'nfe')),
  serie text NOT NULL,
  next_number bigint NOT NULL CHECK (next_number > 0 AND next_number <= 999999999999999),
  seeded_from text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, fiscal_emitter_id, environment, model, serie),
  CONSTRAINT fiscal_numbering_sequences_emitter_fk
    FOREIGN KEY (clinic_id, fiscal_emitter_id)
    REFERENCES public.fiscal_emitters (clinic_id, id)
);

ALTER TABLE public.fiscal_numbering_sequences ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.fiscal_numbering_sequences IS
  'Próximo número fiscal por emitente/ambiente/modelo/série. Semeado com max(número existente)+1 e a config aprovada; nunca usa relógio.';

CREATE OR REPLACE FUNCTION public.hub_fiscal_next_document_number(
  p_clinic_id uuid,
  p_fiscal_emitter_id uuid,
  p_environment text,
  p_model text,
  p_serie text
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing bigint;
  v_config bigint;
  v_number bigint;
BEGIN
  IF p_serie IS NULL OR p_serie !~ '^[0-9]{1,5}$' THEN
    RAISE EXCEPTION 'FISCAL_SERIE_INVALID: %', p_serie USING ERRCODE = 'check_violation';
  END IF;

  SELECT max(CASE WHEN document_number ~ '^[0-9]{1,15}$' THEN document_number::bigint END)
  INTO v_existing
  FROM public.fiscal_documents
  WHERE clinic_id = p_clinic_id
    AND fiscal_emitter_id = p_fiscal_emitter_id
    AND environment = p_environment
    AND model = p_model
    AND serie = p_serie;

  SELECT CASE WHEN p_model = 'nfse' THEN nfse_next_number ELSE nfce_next_number END INTO v_config
  FROM public.fiscal_emitter_config_versions
  WHERE clinic_id = p_clinic_id
    AND fiscal_emitter_id = p_fiscal_emitter_id
    AND environment = p_environment
    AND approval_status = 'approved'
    AND effective_until IS NULL;

  INSERT INTO public.fiscal_numbering_sequences (
    clinic_id, fiscal_emitter_id, environment, model, serie, next_number, seeded_from
  ) VALUES (
    p_clinic_id, p_fiscal_emitter_id, p_environment, p_model, p_serie,
    GREATEST(COALESCE(v_existing, 0) + 1, COALESCE(v_config, 1)),
    format('max_existente=%s;config=%s', COALESCE(v_existing::text, '-'), COALESCE(v_config::text, '-'))
  )
  ON CONFLICT (clinic_id, fiscal_emitter_id, environment, model, serie) DO NOTHING;

  -- Linha travada até o fim da transação: concorrência serializa aqui.
  UPDATE public.fiscal_numbering_sequences
  SET next_number = GREATEST(next_number, COALESCE(v_existing, 0) + 1) + 1,
      updated_at = now()
  WHERE clinic_id = p_clinic_id
    AND fiscal_emitter_id = p_fiscal_emitter_id
    AND environment = p_environment
    AND model = p_model
    AND serie = p_serie
  RETURNING next_number - 1 INTO v_number;

  RETURN v_number;
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_next_document_number(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_next_document_number(uuid, uuid, text, text, text) TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Pedido de emissão idempotente + identidade por documento
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fiscal_issue_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  fiscal_emitter_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment = 'homologation'),
  request_key text NOT NULL CHECK (length(request_key) BETWEEN 8 AND 200),
  request_hash text NOT NULL,
  request_kind text NOT NULL DEFAULT 'issue' CHECK (request_kind IN ('issue', 'substitute')),
  documents_expected integer NOT NULL CHECK (documents_expected BETWEEN 1 AND 50),
  status text NOT NULL DEFAULT 'prepared'
    CHECK (status IN ('prepared', 'processing', 'completed', 'partially_failed', 'failed')),
  emitter_config_version_id uuid NOT NULL,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, request_key),
  UNIQUE (clinic_id, id),
  CONSTRAINT fiscal_issue_requests_unit_fk
    FOREIGN KEY (clinic_id, unit_id) REFERENCES public.units (clinic_id, id),
  CONSTRAINT fiscal_issue_requests_emitter_fk
    FOREIGN KEY (clinic_id, fiscal_emitter_id) REFERENCES public.fiscal_emitters (clinic_id, id)
);

ALTER TABLE public.fiscal_issue_requests ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.fiscal_issue_requests IS
  'Pedido de emissão orquestrado pelo backend. request_key idempotente; cada documento tem identidade própria e recuperação individual.';

ALTER TABLE public.fiscal_documents
  ADD COLUMN IF NOT EXISTS issue_request_id uuid,
  ADD COLUMN IF NOT EXISTS request_doc_index integer,
  ADD COLUMN IF NOT EXISTS hub_guardian_id uuid,
  ADD COLUMN IF NOT EXISTS tomador_kind text,
  ADD COLUMN IF NOT EXISTS tomador_tax_id text,
  ADD COLUMN IF NOT EXISTS tomador_name text,
  ADD COLUMN IF NOT EXISTS last_cstat text,
  ADD COLUMN IF NOT EXISTS last_xmotivo text,
  ADD COLUMN IF NOT EXISTS n_nfse text,
  ADD COLUMN IF NOT EXISTS substitution_reason_code text,
  ADD COLUMN IF NOT EXISTS substitution_reason_text text;

ALTER TABLE public.fiscal_documents
  DROP CONSTRAINT IF EXISTS fiscal_documents_substitution_reason_check;
ALTER TABLE public.fiscal_documents
  ADD CONSTRAINT fiscal_documents_substitution_reason_check CHECK (
    (supersedes_document_id IS NULL AND substitution_reason_code IS NULL AND substitution_reason_text IS NULL)
    OR (supersedes_document_id IS NOT NULL AND issue_request_id IS NULL)
    OR (
      supersedes_document_id IS NOT NULL
      AND substitution_reason_code IN ('01', '02', '03', '04', '05', '99')
      AND (substitution_reason_text IS NULL OR length(substitution_reason_text) BETWEEN 15 AND 255)
      AND (substitution_reason_code <> '99' OR substitution_reason_text IS NOT NULL)
    )
  );

ALTER TABLE public.fiscal_documents
  DROP CONSTRAINT IF EXISTS fiscal_documents_tomador_check;
ALTER TABLE public.fiscal_documents
  ADD CONSTRAINT fiscal_documents_tomador_check CHECK (
    (tomador_kind IS NULL AND tomador_tax_id IS NULL)
    OR (tomador_kind = 'cpf' AND tomador_tax_id ~ '^[0-9]{11}$')
    OR (tomador_kind = 'cnpj' AND tomador_tax_id ~ '^[0-9A-Z]{12}[0-9]{2}$')
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fiscal_documents_issue_request_fk'
  ) THEN
    ALTER TABLE public.fiscal_documents
      ADD CONSTRAINT fiscal_documents_issue_request_fk
      FOREIGN KEY (clinic_id, issue_request_id)
      REFERENCES public.fiscal_issue_requests (clinic_id, id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_documents_request_index
  ON public.fiscal_documents (clinic_id, issue_request_id, request_doc_index)
  WHERE issue_request_id IS NOT NULL;

-- No máximo uma substituição em andamento/autorizada por documento original.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_documents_one_substitute
  ON public.fiscal_documents (clinic_id, supersedes_document_id)
  WHERE supersedes_document_id IS NOT NULL AND legal_status NOT IN ('rejected', 'denied');

CREATE INDEX IF NOT EXISTS idx_fiscal_documents_clinic_created
  ON public.fiscal_documents (clinic_id, created_at DESC);

-- Cobertura de linhas de pedido manual (rastreabilidade anti-duplicidade).
ALTER TABLE public.fiscal_obligation_coverages
  DROP CONSTRAINT IF EXISTS fiscal_obligation_coverages_taxable_item_kind_check;
ALTER TABLE public.fiscal_obligation_coverages
  ADD CONSTRAINT fiscal_obligation_coverages_taxable_item_kind_check CHECK (taxable_item_kind IN (
    'comanda_item', 'receivable_line', 'package_purchase', 'package_redemption', 'manual_request_line'
  ));

-- Linhas do snapshot: descrição congelada (xDescServ) e quantidade.
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS quantity numeric(12, 4);

ALTER TABLE public.fiscal_allocation_snapshot_lines
  DROP CONSTRAINT IF EXISTS fiscal_allocation_snapshot_lines_origin_check;
ALTER TABLE public.fiscal_allocation_snapshot_lines
  ADD CONSTRAINT fiscal_allocation_snapshot_lines_origin_check CHECK (
    tax_resolution_origin IS NULL
    OR tax_resolution_origin IN (
      'service_specific', 'service_group_default', 'inventory_item', 'fee_kind', 'manual_avulso',
      'substitution_original'
    )
  );

/**
 * Prepara pedido de emissão em UMA transação: pedido, obrigação, snapshot congelado,
 * linhas, coberturas, número fiscal, documento prepared e job — antes de qualquer HTTP.
 * Emitente resolvido pelo vínculo vigente da unidade (nunca pelo corpo da requisição).
 * Reenvio com mesma request_key e mesmo hash devolve o estado existente (idempotente).
 */
CREATE OR REPLACE FUNCTION public.hub_fiscal_prepare_issue_request(
  p_clinic_id uuid,
  p_unit_id uuid,
  p_request_key text,
  p_request_hash text,
  p_actor_user_id uuid,
  p_request_kind text,
  p_documents jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.fiscal_issue_requests%ROWTYPE;
  v_emitter_id uuid;
  v_serie text;
  v_config_id uuid;
  v_config_op_simp_nac smallint;
  v_emitter_regime text;
  v_doc jsonb;
  v_line jsonb;
  v_idx integer;
  v_model text;
  v_obligation_id uuid;
  v_snapshot_id uuid;
  v_document_id uuid;
  v_job_id uuid;
  v_number bigint;
  v_supersedes uuid;
  v_orig public.fiscal_documents%ROWTYPE;
  v_sum_gross bigint;
  v_sum_item bigint;
  v_sum_header bigint;
  v_sum_net bigint;
  v_line_no integer;
  v_count integer;
BEGIN
  IF p_request_kind NOT IN ('issue', 'substitute') THEN
    RAISE EXCEPTION 'FISCAL_REQUEST_KIND_INVALID' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_typeof(p_documents) <> 'array' OR jsonb_array_length(p_documents) = 0 THEN
    RAISE EXCEPTION 'FISCAL_REQUEST_EMPTY' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_array_length(p_documents) > 50 THEN
    RAISE EXCEPTION 'FISCAL_REQUEST_TOO_LARGE' USING ERRCODE = 'check_violation';
  END IF;

  -- Idempotência: mesma chave → mesmo pedido (hash divergente é conflito explícito).
  SELECT * INTO v_req FROM public.fiscal_issue_requests
  WHERE clinic_id = p_clinic_id AND request_key = p_request_key
  FOR UPDATE;
  IF FOUND THEN
    IF v_req.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'FISCAL_REQUEST_KEY_REUSED: request_key já usada com outro conteúdo'
        USING ERRCODE = 'unique_violation';
    END IF;
    RETURN public.hub_fiscal_issue_request_state(p_clinic_id, v_req.id) || jsonb_build_object('replayed', true);
  END IF;

  -- Emitente vigente da unidade (vínculo explícito).
  SELECT fiscal_emitter_id INTO v_emitter_id
  FROM public.fiscal_unit_emitters
  WHERE clinic_id = p_clinic_id AND unit_id = p_unit_id
    AND validity_period @> now()
  ORDER BY effective_from DESC
  LIMIT 1;
  IF v_emitter_id IS NULL THEN
    RAISE EXCEPTION 'FISCAL_UNIT_WITHOUT_EMITTER: unidade sem emitente vigente'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT nfse_serie, id, nfse_op_simp_nac INTO v_serie, v_config_id, v_config_op_simp_nac
  FROM public.fiscal_emitter_config_versions
  WHERE clinic_id = p_clinic_id AND fiscal_emitter_id = v_emitter_id
    AND environment = 'homologation' AND approval_status = 'approved'
    AND effective_until IS NULL;
  IF v_serie IS NULL THEN
    RAISE EXCEPTION 'FISCAL_EMITTER_CONFIG_NOT_APPROVED: aprove a configuração tributária do emitente'
      USING ERRCODE = 'check_violation';
  END IF;

  -- O regime pode mudar depois da aprovação; a configuração vigente precisa continuar coerente.
  SELECT tax_regime INTO v_emitter_regime
  FROM public.fiscal_emitters WHERE clinic_id = p_clinic_id AND id = v_emitter_id;
  IF v_config_op_simp_nac IS DISTINCT FROM (CASE v_emitter_regime
       WHEN 'normal' THEN 1 WHEN 'simples_mei' THEN 2 WHEN 'simples_me_epp' THEN 3 END) THEN
    RAISE EXCEPTION 'FISCAL_EMITTER_REGIME_CONFIG_MISMATCH: regime % do emitente difere da configuração aprovada', v_emitter_regime
      USING ERRCODE = 'check_violation';
  END IF;

  -- Corrida com a mesma chave: o segundo aguarda o commit do primeiro e devolve o mesmo pedido.
  INSERT INTO public.fiscal_issue_requests (
    clinic_id, unit_id, fiscal_emitter_id, environment, request_key, request_hash,
    request_kind, documents_expected, status, created_by_user_id, emitter_config_version_id
  ) VALUES (
    p_clinic_id, p_unit_id, v_emitter_id, 'homologation', p_request_key, p_request_hash,
    p_request_kind, jsonb_array_length(p_documents), 'prepared', p_actor_user_id, v_config_id
  )
  ON CONFLICT (clinic_id, request_key) DO NOTHING
  RETURNING * INTO v_req;
  IF v_req.id IS NULL THEN
    SELECT * INTO v_req FROM public.fiscal_issue_requests
    WHERE clinic_id = p_clinic_id AND request_key = p_request_key;
    IF v_req.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'FISCAL_REQUEST_KEY_REUSED: request_key já usada com outro conteúdo'
        USING ERRCODE = 'unique_violation';
    END IF;
    RETURN public.hub_fiscal_issue_request_state(p_clinic_id, v_req.id) || jsonb_build_object('replayed', true);
  END IF;

  v_idx := 0;
  FOR v_doc IN SELECT value FROM jsonb_array_elements(p_documents)
  LOOP
    v_model := v_doc->>'model';
    IF v_model IS DISTINCT FROM 'nfse' THEN
      -- NFC-e live permanece bloqueada (apenas simulação fora deste fluxo).
      RAISE EXCEPTION 'FISCAL_MODEL_LIVE_BLOCKED: %', v_model USING ERRCODE = 'check_violation';
    END IF;
    IF jsonb_typeof(v_doc->'lines') <> 'array' OR jsonb_array_length(v_doc->'lines') = 0 THEN
      RAISE EXCEPTION 'FISCAL_DOCUMENT_WITHOUT_LINES: documento %', v_idx USING ERRCODE = 'check_violation';
    END IF;

    v_supersedes := NULLIF(v_doc->>'supersedes_document_id', '')::uuid;
    IF p_request_kind = 'substitute' THEN
      IF v_supersedes IS NULL OR jsonb_array_length(p_documents) <> 1 THEN
        RAISE EXCEPTION 'FISCAL_SUBSTITUTION_SHAPE: substituição exige exatamente um documento original'
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT * INTO v_orig FROM public.fiscal_documents
      WHERE clinic_id = p_clinic_id AND id = v_supersedes
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'FISCAL_SUBSTITUTION_ORIGINAL_NOT_FOUND' USING ERRCODE = 'check_violation';
      END IF;
      IF v_orig.legal_status <> 'authorized' OR v_orig.access_key IS NULL THEN
        RAISE EXCEPTION 'FISCAL_SUBSTITUTION_ORIGINAL_NOT_AUTHORIZED: status %', v_orig.legal_status
          USING ERRCODE = 'check_violation';
      END IF;
      IF v_orig.fiscal_emitter_id <> v_emitter_id THEN
        RAISE EXCEPTION 'FISCAL_SUBSTITUTION_EMITTER_MISMATCH' USING ERRCODE = 'check_violation';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.fiscal_obligations o
        WHERE o.clinic_id = p_clinic_id AND o.id = v_orig.obligation_id AND o.unit_id = p_unit_id
      ) THEN
        RAISE EXCEPTION 'FISCAL_SUBSTITUTION_UNIT_MISMATCH' USING ERRCODE = 'check_violation';
      END IF;
      IF COALESCE(v_doc#>>'{substitution,reason_code}', '') NOT IN ('01', '02', '03', '04', '05', '99') THEN
        RAISE EXCEPTION 'FISCAL_SUBSTITUTION_REASON_INVALID: cMotivo 01-05 ou 99'
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF v_supersedes IS NOT NULL THEN
      RAISE EXCEPTION 'FISCAL_REQUEST_KIND_MISMATCH' USING ERRCODE = 'check_violation';
    END IF;

    SELECT
      COALESCE(sum((l->>'gross_cents')::bigint), 0),
      COALESCE(sum((l->>'item_discount_cents')::bigint), 0),
      COALESCE(sum((l->>'header_discount_cents')::bigint), 0),
      COALESCE(sum((l->>'net_cents')::bigint), 0)
    INTO v_sum_gross, v_sum_item, v_sum_header, v_sum_net
    FROM jsonb_array_elements(v_doc->'lines') l;
    IF v_sum_net <= 0 THEN
      RAISE EXCEPTION 'FISCAL_DOCUMENT_NON_POSITIVE: documento %', v_idx USING ERRCODE = 'check_violation';
    END IF;

    INSERT INTO public.fiscal_obligations (
      clinic_id, unit_id, fiscal_emitter_id, environment, model, operation_nature,
      source_origin, obligation_status
    ) VALUES (
      p_clinic_id, p_unit_id, v_emitter_id, 'homologation', 'nfse', 'service_execution',
      'manual_panel', 'issuance_in_progress'
    )
    RETURNING id INTO v_obligation_id;

    INSERT INTO public.fiscal_allocation_snapshots (
      clinic_id, obligation_id, revision_no, net_amount_at_sale_cents,
      header_discount_applied_cents, header_discount_applied_known,
      total_gross_cents, total_item_discount_cents, total_header_discount_cents,
      total_net_cents, payload_hash
    ) VALUES (
      p_clinic_id, v_obligation_id, 1, v_sum_net,
      v_sum_header, true,
      v_sum_gross, v_sum_item, v_sum_header, v_sum_net,
      COALESCE(v_doc->>'payload_hash', p_request_hash)
    )
    RETURNING id INTO v_snapshot_id;

    v_line_no := 0;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_doc->'lines')
    LOOP
      INSERT INTO public.fiscal_allocation_snapshot_lines (
        clinic_id, snapshot_id, line_id, target_model, gross_cents, item_discount_cents,
        header_discount_cents, net_cents, sort_order, hub_service_type_id, hub_inventory_item_id,
        hub_service_group_id, fiscal_tax_profile_id, fiscal_tax_profile_version_id,
        tax_resolution_origin, tax_codes_json, description, quantity
      ) VALUES (
        p_clinic_id, v_snapshot_id, COALESCE(v_line->>'line_id', v_line_no::text), 'nfse',
        (v_line->>'gross_cents')::bigint, (v_line->>'item_discount_cents')::bigint,
        (v_line->>'header_discount_cents')::bigint, (v_line->>'net_cents')::bigint, v_line_no,
        NULLIF(v_line->>'hub_service_type_id', '')::uuid,
        NULLIF(v_line->>'hub_inventory_item_id', '')::uuid,
        NULLIF(v_line->>'hub_service_group_id', '')::uuid,
        NULLIF(v_line->>'fiscal_tax_profile_id', '')::uuid,
        NULLIF(v_line->>'fiscal_tax_profile_version_id', '')::uuid,
        v_line->>'tax_resolution_origin', v_line->'tax_codes_json',
        v_line->>'description', NULLIF(v_line->>'quantity', '')::numeric
      );

      INSERT INTO public.fiscal_obligation_coverages (
        clinic_id, obligation_id, fiscal_emitter_id, environment, model, operation_nature,
        taxable_item_kind, taxable_item_id, fingerprint, request_origin
      ) VALUES (
        p_clinic_id, v_obligation_id, v_emitter_id, 'homologation', 'nfse', 'service_execution',
        'manual_request_line', gen_random_uuid(),
        format('req:%s:doc:%s:line:%s', v_req.id, v_idx, v_line_no), 'manual_panel'
      );
      v_line_no := v_line_no + 1;
    END LOOP;

    UPDATE public.fiscal_allocation_snapshots SET frozen_at = now()
    WHERE clinic_id = p_clinic_id AND id = v_snapshot_id;

    v_number := public.hub_fiscal_next_document_number(
      p_clinic_id, v_emitter_id, 'homologation', 'nfse', v_serie
    );

    INSERT INTO public.fiscal_documents (
      clinic_id, obligation_id, snapshot_id, fiscal_emitter_id, environment, model,
      serie, document_number, legal_status, transmission_status, event_status, is_live,
      supersedes_document_id, issue_request_id, request_doc_index,
      substitution_reason_code, substitution_reason_text,
      hub_guardian_id, tomador_kind, tomador_tax_id, tomador_name
    ) VALUES (
      p_clinic_id, v_obligation_id, v_snapshot_id, v_emitter_id, 'homologation', 'nfse',
      v_serie, v_number::text, 'prepared', 'queued', 'none', true,
      v_supersedes, v_req.id, v_idx,
      NULLIF(v_doc#>>'{substitution,reason_code}', ''),
      NULLIF(v_doc#>>'{substitution,reason_text}', ''),
      NULLIF(v_doc#>>'{tomador,hub_guardian_id}', '')::uuid,
      NULLIF(v_doc#>>'{tomador,kind}', ''),
      NULLIF(v_doc#>>'{tomador,tax_id}', ''),
      NULLIF(v_doc#>>'{tomador,name}', '')
    )
    RETURNING id INTO v_document_id;

    UPDATE public.fiscal_obligation_coverages SET document_id = v_document_id
    WHERE clinic_id = p_clinic_id AND obligation_id = v_obligation_id;

    INSERT INTO public.fiscal_outbox_jobs (
      clinic_id, fiscal_emitter_id, document_id, kind, status,
      idempotency_key, fencing_token, attempt_no, payload_hash
    ) VALUES (
      p_clinic_id, v_emitter_id, v_document_id, 'transmit_document', 'pending',
      format('issue:%s:%s', v_req.id, v_idx), 0, 0,
      COALESCE(v_doc->>'payload_hash', p_request_hash)
    )
    RETURNING id INTO v_job_id;

    v_idx := v_idx + 1;
  END LOOP;

  SELECT count(*) INTO v_count FROM public.fiscal_documents
  WHERE clinic_id = p_clinic_id AND issue_request_id = v_req.id;
  IF v_count <> v_req.documents_expected THEN
    RAISE EXCEPTION 'FISCAL_REQUEST_DOCUMENT_COUNT_MISMATCH' USING ERRCODE = 'check_violation';
  END IF;

  RETURN public.hub_fiscal_issue_request_state(p_clinic_id, v_req.id) || jsonb_build_object('replayed', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.hub_fiscal_issue_request_state(
  p_clinic_id uuid,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'request', to_jsonb(r),
    'documents', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'document_id', d.id,
        'request_doc_index', d.request_doc_index,
        'serie', d.serie,
        'document_number', d.document_number,
        'dps_id_42', d.dps_id_42,
        'dps_id_45', d.dps_id_45,
        'legal_status', d.legal_status,
        'transmission_status', d.transmission_status,
        'access_key', d.access_key,
        'n_nfse', d.n_nfse,
        'last_cstat', d.last_cstat,
        'last_xmotivo', d.last_xmotivo,
        'outbox_job_id', j.id,
        'job_status', j.status,
        'total_net_cents', s.total_net_cents
      ) ORDER BY d.request_doc_index)
      FROM public.fiscal_documents d
      JOIN public.fiscal_allocation_snapshots s
        ON s.clinic_id = d.clinic_id AND s.id = d.snapshot_id
      LEFT JOIN public.fiscal_outbox_jobs j
        ON j.clinic_id = d.clinic_id AND j.document_id = d.id AND j.kind = 'transmit_document'
      WHERE d.clinic_id = p_clinic_id AND d.issue_request_id = r.id
    ), '[]'::jsonb)
  )
  FROM public.fiscal_issue_requests r
  WHERE r.clinic_id = p_clinic_id AND r.id = p_request_id;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_prepare_issue_request(uuid, uuid, text, text, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_prepare_issue_request(uuid, uuid, text, text, uuid, text, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.hub_fiscal_issue_request_state(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_issue_request_state(uuid, uuid) TO service_role;

/**
 * Persiste a DPS assinada e o Id da DPS ANTES do HTTP. Idempotente: a mesma DPS pode
 * ser reapresentada; DPS diferente para o mesmo documento é recusada (identidade fixa).
 */
CREATE OR REPLACE FUNCTION public.hub_fiscal_attach_signed_dps(
  p_clinic_id uuid,
  p_document_id uuid,
  p_dps_id_45 text,
  p_dps_id_42 text,
  p_signed_xml_b64 text,
  p_signed_sha256 text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_doc public.fiscal_documents%ROWTYPE;
  v_existing public.fiscal_document_artifacts%ROWTYPE;
BEGIN
  SELECT * INTO v_doc FROM public.fiscal_documents
  WHERE clinic_id = p_clinic_id AND id = p_document_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;

  SELECT * INTO v_existing FROM public.fiscal_document_artifacts
  WHERE clinic_id = p_clinic_id AND document_id = p_document_id AND artifact_kind = 'signed_xml'
  ORDER BY created_at
  LIMIT 1;
  IF FOUND THEN
    IF v_existing.sha256_hex <> p_signed_sha256 THEN
      RAISE EXCEPTION 'FISCAL_SIGNED_DPS_DIVERGENT: documento já tem DPS assinada diferente'
        USING ERRCODE = 'unique_violation';
    END IF;
    RETURN jsonb_build_object('attached', false, 'artifact_id', v_existing.id);
  END IF;

  IF v_doc.legal_status <> 'prepared' THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_NOT_PREPARED: %', v_doc.legal_status USING ERRCODE = 'check_violation';
  END IF;
  IF v_doc.dps_id_42 IS NOT NULL AND v_doc.dps_id_42 <> p_dps_id_42 THEN
    RAISE EXCEPTION 'FISCAL_DPS_ID_DIVERGENT' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.fiscal_documents
  SET dps_id_45 = p_dps_id_45, dps_id_42 = p_dps_id_42, updated_at = now()
  WHERE clinic_id = p_clinic_id AND id = p_document_id;

  INSERT INTO public.fiscal_document_artifacts (
    clinic_id, document_id, artifact_kind, storage_path, sha256_hex,
    retention_policy_code, retention_years
  ) VALUES (
    p_clinic_id, p_document_id, 'signed_xml', 'ephemeral:inline-b64:' || p_signed_xml_b64,
    p_signed_sha256, 'homolog_ephemeral', 1
  )
  RETURNING * INTO v_existing;

  RETURN jsonb_build_object('attached', true, 'artifact_id', v_existing.id);
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_attach_signed_dps(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_attach_signed_dps(uuid, uuid, text, text, text, text) TO service_role;

/**
 * Contexto de transmissão de UM documento, todo do banco: documento, linhas congeladas
 * do snapshot, emitente, a versão de configuração aprovada usada no preparo, DPS
 * assinada (se já houver), job e chave da NFS-e substituída. Nada vem da requisição.
 */
CREATE OR REPLACE FUNCTION public.hub_fiscal_document_transmission_context(
  p_clinic_id uuid,
  p_document_id uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'document', jsonb_build_object(
      'id', d.id,
      'issue_request_id', d.issue_request_id,
      'request_doc_index', d.request_doc_index,
      'serie', d.serie,
      'document_number', d.document_number,
      'legal_status', d.legal_status,
      'transmission_status', d.transmission_status,
      'access_key', d.access_key,
      'dps_id_42', d.dps_id_42,
      'dps_id_45', d.dps_id_45,
      'tomador_kind', d.tomador_kind,
      'tomador_tax_id', d.tomador_tax_id,
      'tomador_name', d.tomador_name,
      'hub_guardian_id', d.hub_guardian_id,
      'supersedes_document_id', d.supersedes_document_id,
      'substitution_reason_code', d.substitution_reason_code,
      'substitution_reason_text', d.substitution_reason_text
    ),
    'unit_id', o.unit_id,
    'emitter', (
      SELECT to_jsonb(e) - 'created_at' - 'updated_at'
      FROM public.fiscal_emitters e
      WHERE e.clinic_id = d.clinic_id AND e.id = d.fiscal_emitter_id
    ),
    'config', (
      SELECT to_jsonb(c)
      FROM public.fiscal_emitter_config_versions c
      WHERE c.clinic_id = d.clinic_id AND c.id = r.emitter_config_version_id
    ),
    'lines', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'line_id', l.line_id,
        'description', l.description,
        'quantity', l.quantity,
        'gross_cents', l.gross_cents,
        'item_discount_cents', l.item_discount_cents,
        'header_discount_cents', l.header_discount_cents,
        'net_cents', l.net_cents,
        'fiscal_tax_profile_version_id', l.fiscal_tax_profile_version_id,
        'tax_resolution_origin', l.tax_resolution_origin,
        'tax_codes_json', l.tax_codes_json
      ) ORDER BY l.sort_order)
      FROM public.fiscal_allocation_snapshot_lines l
      WHERE l.clinic_id = d.clinic_id AND l.snapshot_id = d.snapshot_id
    ), '[]'::jsonb),
    'signed_dps', (
      SELECT jsonb_build_object('storage_path', a.storage_path, 'sha256_hex', a.sha256_hex)
      FROM public.fiscal_document_artifacts a
      WHERE a.clinic_id = d.clinic_id AND a.document_id = d.id AND a.artifact_kind = 'signed_xml'
      ORDER BY a.created_at
      LIMIT 1
    ),
    'job', (
      SELECT jsonb_build_object(
        'id', j.id, 'status', j.status, 'attempt_no', j.attempt_no,
        'fencing_token', j.fencing_token, 'lease_expires_at', j.lease_expires_at
      )
      FROM public.fiscal_outbox_jobs j
      WHERE j.clinic_id = d.clinic_id AND j.document_id = d.id AND j.kind = 'transmit_document'
      ORDER BY j.created_at
      LIMIT 1
    ),
    'original', (
      SELECT jsonb_build_object('id', od.id, 'access_key', od.access_key, 'legal_status', od.legal_status)
      FROM public.fiscal_documents od
      WHERE od.clinic_id = d.clinic_id AND od.id = d.supersedes_document_id
    ),
    'substitute', (
      SELECT jsonb_build_object('id', sd.id, 'access_key', sd.access_key, 'legal_status', sd.legal_status)
      FROM public.fiscal_documents sd
      WHERE sd.clinic_id = d.clinic_id AND sd.supersedes_document_id = d.id
        AND sd.legal_status NOT IN ('rejected', 'denied')
      ORDER BY sd.created_at DESC
      LIMIT 1
    )
  )
  FROM public.fiscal_documents d
  JOIN public.fiscal_obligations o ON o.clinic_id = d.clinic_id AND o.id = d.obligation_id
  LEFT JOIN public.fiscal_issue_requests r ON r.clinic_id = d.clinic_id AND r.id = d.issue_request_id
  WHERE d.clinic_id = p_clinic_id AND d.id = p_document_id;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_document_transmission_context(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_document_transmission_context(uuid, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 7. Lease por job + clínica (o lease global FIFO deixa de existir)
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.hub_fiscal_outbox_lease(text, integer);
DROP FUNCTION IF EXISTS public.hub_fiscal_reserve_identity_and_enqueue(
  uuid, uuid, uuid, uuid, text, text, text, text, text, text, text, text
);

CREATE OR REPLACE FUNCTION public.hub_fiscal_outbox_lease_job(
  p_clinic_id uuid,
  p_job_id uuid,
  p_worker_id text,
  p_lease_ms integer DEFAULT 60000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.fiscal_outbox_jobs%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v_job FROM public.fiscal_outbox_jobs
  WHERE clinic_id = p_clinic_id AND id = p_job_id
  FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.fiscal_outbox_jobs WHERE clinic_id = p_clinic_id AND id = p_job_id) THEN
      RETURN jsonb_build_object('leased', false, 'reason', 'busy');
    END IF;
    RETURN jsonb_build_object('leased', false, 'reason', 'not_found');
  END IF;

  IF v_job.status = 'leased' AND v_job.lease_expires_at > v_now THEN
    RETURN jsonb_build_object('leased', false, 'reason', 'busy', 'job', to_jsonb(v_job));
  END IF;
  IF v_job.status NOT IN ('pending', 'failed_transient', 'leased') THEN
    RETURN jsonb_build_object('leased', false, 'reason', 'terminal', 'job', to_jsonb(v_job));
  END IF;

  UPDATE public.fiscal_outbox_jobs
  SET status = 'leased',
      fencing_token = fencing_token + 1,
      attempt_no = attempt_no + 1,
      worker_id = p_worker_id,
      lease_expires_at = v_now + make_interval(secs => GREATEST(1, p_lease_ms) / 1000.0),
      updated_at = v_now
  WHERE id = v_job.id
  RETURNING * INTO v_job;

  RETURN jsonb_build_object('leased', true, 'job', to_jsonb(v_job));
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_outbox_lease_job(uuid, uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_outbox_lease_job(uuid, uuid, text, integer) TO service_role;

-- Conclusão escopada por clínica (a versão sem clínica deixa de existir).
DROP FUNCTION IF EXISTS public.hub_fiscal_outbox_complete(uuid, bigint, text, text);

-- -----------------------------------------------------------------------------
-- 8. Resultado de transmissão atômico
-- -----------------------------------------------------------------------------
ALTER TABLE public.fiscal_transmission_attempts
  ADD COLUMN IF NOT EXISTS outbox_job_id uuid,
  ADD COLUMN IF NOT EXISTS c_stat text,
  ADD COLUMN IF NOT EXISTS x_motivo text;

ALTER TABLE public.fiscal_transmission_attempts
  DROP CONSTRAINT IF EXISTS fiscal_transmission_attempts_outcome_check;
ALTER TABLE public.fiscal_transmission_attempts
  ADD CONSTRAINT fiscal_transmission_attempts_outcome_check CHECK (outcome IN (
    'authorized', 'rejected', 'unknown', 'transient', 'recovered_authorized', 'recovered_not_found'
  ));

/**
 * Registra o resultado de uma tentativa com fencing: tentativa + documento + job + pedido.
 * authorized → documento authorized + XML autorizado; rejected → documento rejected (terminal,
 * libera coberturas); unknown → unknown_outcome (recuperação consulta a SEFIN antes de reenviar);
 * transient → falha ANTES do envio (documento continua queued).
 */
CREATE OR REPLACE FUNCTION public.hub_fiscal_record_transmission_outcome(
  p_clinic_id uuid,
  p_job_id uuid,
  p_fencing_token bigint,
  p_outcome text,
  p_http_status integer DEFAULT NULL,
  p_c_stat text DEFAULT NULL,
  p_x_motivo text DEFAULT NULL,
  p_access_key text DEFAULT NULL,
  p_n_nfse text DEFAULT NULL,
  p_authorized_xml_b64 text DEFAULT NULL,
  p_authorized_sha256 text DEFAULT NULL,
  p_error_sanitized text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.fiscal_outbox_jobs%ROWTYPE;
  v_doc public.fiscal_documents%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_job_status text;
BEGIN
  IF p_outcome NOT IN ('authorized', 'rejected', 'unknown', 'transient',
                       'recovered_authorized', 'recovered_not_found') THEN
    RAISE EXCEPTION 'FISCAL_OUTCOME_INVALID: %', p_outcome USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_job FROM public.fiscal_outbox_jobs
  WHERE clinic_id = p_clinic_id AND id = p_job_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'job_not_found');
  END IF;
  IF v_job.fencing_token IS DISTINCT FROM p_fencing_token THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stale_fencing_token');
  END IF;
  IF v_job.status <> 'leased' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'job_not_leased');
  END IF;

  SELECT * INTO v_doc FROM public.fiscal_documents
  WHERE clinic_id = p_clinic_id AND id = v_job.document_id
  FOR UPDATE;

  INSERT INTO public.fiscal_transmission_attempts (
    clinic_id, document_id, attempt_no, fencing_token, worker_id, http_status,
    outcome, error_sanitized, outbox_job_id, c_stat, x_motivo
  ) VALUES (
    p_clinic_id, v_doc.id, v_job.attempt_no, v_job.fencing_token, COALESCE(v_job.worker_id, '-'),
    p_http_status, p_outcome, left(p_error_sanitized, 500), v_job.id, p_c_stat, left(p_x_motivo, 500)
  );

  IF p_outcome IN ('authorized', 'recovered_authorized') THEN
    IF p_access_key IS NULL OR p_authorized_xml_b64 IS NULL OR p_authorized_sha256 IS NULL THEN
      RAISE EXCEPTION 'FISCAL_AUTHORIZED_WITHOUT_XML' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.fiscal_documents
    SET legal_status = 'authorized', transmission_status = 'succeeded',
        access_key = p_access_key, n_nfse = COALESCE(p_n_nfse, n_nfse),
        last_cstat = p_c_stat, last_xmotivo = left(p_x_motivo, 500), updated_at = v_now
    WHERE clinic_id = p_clinic_id AND id = v_doc.id;
    IF NOT EXISTS (
      SELECT 1 FROM public.fiscal_document_artifacts
      WHERE clinic_id = p_clinic_id AND document_id = v_doc.id AND artifact_kind = 'authorized_xml'
    ) THEN
      INSERT INTO public.fiscal_document_artifacts (
        clinic_id, document_id, artifact_kind, storage_path, sha256_hex,
        retention_policy_code, retention_years
      ) VALUES (
        p_clinic_id, v_doc.id, 'authorized_xml', 'ephemeral:inline-b64:' || p_authorized_xml_b64,
        p_authorized_sha256, 'homolog_ephemeral', 1
      );
    END IF;
    UPDATE public.fiscal_obligations SET obligation_status = 'fulfilled', updated_at = v_now
    WHERE clinic_id = p_clinic_id AND id = v_doc.obligation_id;
    v_job_status := 'succeeded';
  ELSIF p_outcome = 'rejected' THEN
    UPDATE public.fiscal_documents
    SET legal_status = 'rejected', transmission_status = 'failed_permanent', is_live = false,
        last_cstat = p_c_stat, last_xmotivo = left(p_x_motivo, 500), updated_at = v_now
    WHERE clinic_id = p_clinic_id AND id = v_doc.id;
    UPDATE public.fiscal_obligation_coverages SET is_live = false
    WHERE clinic_id = p_clinic_id AND document_id = v_doc.id;
    UPDATE public.fiscal_obligations SET obligation_status = 'cancelled', updated_at = v_now
    WHERE clinic_id = p_clinic_id AND id = v_doc.obligation_id;
    v_job_status := 'failed_permanent';
  ELSIF p_outcome IN ('unknown', 'recovered_not_found') THEN
    UPDATE public.fiscal_documents
    SET transmission_status = 'unknown_outcome', updated_at = v_now
    WHERE clinic_id = p_clinic_id AND id = v_doc.id;
    UPDATE public.fiscal_obligation_coverages SET has_unknown_outcome = true
    WHERE clinic_id = p_clinic_id AND document_id = v_doc.id;
    v_job_status := 'failed_transient';
  ELSE
    v_job_status := 'failed_transient';
  END IF;

  UPDATE public.fiscal_outbox_jobs
  SET status = v_job_status,
      last_error_sanitized = left(COALESCE(p_error_sanitized,
        CASE WHEN p_c_stat IS NOT NULL THEN p_c_stat || ' ' || COALESCE(p_x_motivo, '') END), 500),
      lease_expires_at = NULL,
      worker_id = NULL,
      updated_at = v_now
  WHERE id = v_job.id;

  IF v_doc.issue_request_id IS NOT NULL THEN
    PERFORM public.hub_fiscal_refresh_issue_request_status(p_clinic_id, v_doc.issue_request_id);
  END IF;

  RETURN jsonb_build_object('ok', true, 'job_status', v_job_status, 'document_id', v_doc.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.hub_fiscal_refresh_issue_request_status(
  p_clinic_id uuid,
  p_request_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer;
  v_ok integer;
  v_failed integer;
  v_status text;
BEGIN
  SELECT count(*),
         count(*) FILTER (WHERE legal_status IN ('authorized', 'cancelled', 'superseded')),
         count(*) FILTER (WHERE legal_status IN ('rejected', 'denied'))
  INTO v_total, v_ok, v_failed
  FROM public.fiscal_documents
  WHERE clinic_id = p_clinic_id AND issue_request_id = p_request_id;

  v_status := CASE
    WHEN v_ok = v_total THEN 'completed'
    WHEN v_failed = v_total THEN 'failed'
    WHEN v_ok + v_failed = v_total THEN 'partially_failed'
    ELSE 'processing'
  END;

  UPDATE public.fiscal_issue_requests SET status = v_status, updated_at = now()
  WHERE clinic_id = p_clinic_id AND id = p_request_id;
  RETURN v_status;
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_record_transmission_outcome(
  uuid, uuid, bigint, text, integer, text, text, text, text, text, text, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_record_transmission_outcome(
  uuid, uuid, bigint, text, integer, text, text, text, text, text, text, text
) TO service_role;
REVOKE ALL ON FUNCTION public.hub_fiscal_refresh_issue_request_status(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_refresh_issue_request_status(uuid, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 9. Eventos governamentais persistidos com XML original
-- -----------------------------------------------------------------------------
ALTER TABLE public.fiscal_document_events
  ADD COLUMN IF NOT EXISTS c_stat text,
  ADD COLUMN IF NOT EXISTS x_motivo text,
  ADD COLUMN IF NOT EXISTS n_prot text,
  ADD COLUMN IF NOT EXISTS dh_proc timestamptz,
  ADD COLUMN IF NOT EXISTS source text,
  ADD COLUMN IF NOT EXISTS artifact_id uuid,
  ADD COLUMN IF NOT EXISTS reason_code text,
  ADD COLUMN IF NOT EXISTS reason_text text,
  ADD COLUMN IF NOT EXISTS related_document_id uuid,
  ADD COLUMN IF NOT EXISTS actor_user_id uuid;

ALTER TABLE public.fiscal_document_events
  DROP CONSTRAINT IF EXISTS fiscal_document_events_source_check;
ALTER TABLE public.fiscal_document_events
  ADD CONSTRAINT fiscal_document_events_source_check CHECK (
    source IS NULL OR source IN ('sefin_response', 'sefin_recovery')
  );

ALTER TABLE public.fiscal_document_artifacts
  ADD COLUMN IF NOT EXISTS event_type text,
  ADD COLUMN IF NOT EXISTS event_sequence_no integer;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_artifact_event
  ON public.fiscal_document_artifacts (clinic_id, document_id, event_type, event_sequence_no)
  WHERE artifact_kind = 'event_xml' AND event_type IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_artifact_signed_authorized
  ON public.fiscal_document_artifacts (clinic_id, document_id, artifact_kind)
  WHERE artifact_kind IN ('signed_xml', 'authorized_xml');

/**
 * Registra evento homologado pela SEFIN (cancelamento 101101 / cancelamento por
 * substituição 105102) com o XML original e aplica a transição do documento.
 * Idempotente por (documento, tipo, sequência) e hash do XML.
 */
CREATE OR REPLACE FUNCTION public.hub_fiscal_register_document_event(
  p_clinic_id uuid,
  p_document_id uuid,
  p_event_type text,
  p_sequence_no integer,
  p_source text,
  p_event_xml_b64 text,
  p_event_sha256 text,
  p_c_stat text DEFAULT NULL,
  p_x_motivo text DEFAULT NULL,
  p_n_prot text DEFAULT NULL,
  p_dh_proc timestamptz DEFAULT NULL,
  p_reason_code text DEFAULT NULL,
  p_reason_text text DEFAULT NULL,
  p_related_document_id uuid DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_doc public.fiscal_documents%ROWTYPE;
  v_event public.fiscal_document_events%ROWTYPE;
  v_artifact_id uuid;
  v_existing_sha text;
  v_target_legal text;
  v_target_event text;
BEGIN
  IF p_event_type NOT IN ('e101101', 'e105102') THEN
    RAISE EXCEPTION 'FISCAL_EVENT_TYPE_UNSUPPORTED: %', p_event_type USING ERRCODE = 'check_violation';
  END IF;
  IF p_event_xml_b64 IS NULL OR p_event_sha256 IS NULL THEN
    RAISE EXCEPTION 'FISCAL_EVENT_WITHOUT_XML' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_doc FROM public.fiscal_documents
  WHERE clinic_id = p_clinic_id AND id = p_document_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;

  IF p_event_type = 'e101101' THEN
    v_target_legal := 'cancelled';
    v_target_event := 'cancel_authorized';
  ELSE
    v_target_legal := 'superseded';
    v_target_event := 'substitute_authorized';
  END IF;

  IF v_doc.legal_status NOT IN ('authorized', v_target_legal) THEN
    RAISE EXCEPTION 'FISCAL_EVENT_INVALID_TRANSITION: documento % não aceita %', v_doc.legal_status, p_event_type
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_event FROM public.fiscal_document_events
  WHERE clinic_id = p_clinic_id AND document_id = p_document_id
    AND event_type = p_event_type AND sequence_no = p_sequence_no;
  IF FOUND THEN
    SELECT sha256_hex INTO v_existing_sha FROM public.fiscal_document_artifacts
    WHERE clinic_id = p_clinic_id AND id = v_event.artifact_id;
    IF v_existing_sha IS DISTINCT FROM p_event_sha256 THEN
      RAISE EXCEPTION 'FISCAL_EVENT_XML_DIVERGENT' USING ERRCODE = 'unique_violation';
    END IF;
    RETURN jsonb_build_object('registered', false, 'event_id', v_event.id);
  END IF;

  INSERT INTO public.fiscal_document_artifacts (
    clinic_id, document_id, artifact_kind, storage_path, sha256_hex,
    retention_policy_code, retention_years, event_type, event_sequence_no
  ) VALUES (
    p_clinic_id, p_document_id, 'event_xml', 'ephemeral:inline-b64:' || p_event_xml_b64,
    p_event_sha256, 'homolog_ephemeral', 1, p_event_type, p_sequence_no
  )
  RETURNING id INTO v_artifact_id;

  INSERT INTO public.fiscal_document_events (
    clinic_id, document_id, event_type, sequence_no, fencing_token, status,
    c_stat, x_motivo, n_prot, dh_proc, source, artifact_id, reason_code, reason_text,
    related_document_id, actor_user_id
  ) VALUES (
    p_clinic_id, p_document_id, p_event_type, p_sequence_no, 0, 'authorized',
    p_c_stat, left(p_x_motivo, 500), p_n_prot, p_dh_proc, p_source, v_artifact_id,
    p_reason_code, left(p_reason_text, 500), p_related_document_id, p_actor_user_id
  )
  RETURNING * INTO v_event;

  -- Documento já no estado alvo (ex.: cancelado antes desta migration): só anexa a evidência.
  IF v_doc.legal_status = 'authorized' THEN
    UPDATE public.fiscal_documents
    SET legal_status = v_target_legal, event_status = v_target_event, is_live = false,
        updated_at = now()
    WHERE clinic_id = p_clinic_id AND id = p_document_id;
  END IF;

  RETURN jsonb_build_object('registered', true, 'event_id', v_event.id, 'artifact_id', v_artifact_id);
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_register_document_event(
  uuid, uuid, text, integer, text, text, text, text, text, text, timestamptz, text, text, uuid, uuid
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_register_document_event(
  uuid, uuid, text, integer, text, text, text, text, text, text, timestamptz, text, text, uuid, uuid
) TO service_role;

-- -----------------------------------------------------------------------------
-- 10. Imutabilidade
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_fiscal_append_only()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'FISCAL_APPEND_ONLY: % em % é proibido', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'check_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_transmission_attempts_append_only ON public.fiscal_transmission_attempts;
CREATE TRIGGER trg_fiscal_transmission_attempts_append_only
  BEFORE UPDATE OR DELETE ON public.fiscal_transmission_attempts
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_append_only();

DROP TRIGGER IF EXISTS trg_fiscal_document_events_append_only ON public.fiscal_document_events;
CREATE TRIGGER trg_fiscal_document_events_append_only
  BEFORE UPDATE OR DELETE ON public.fiscal_document_events
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_append_only();

DROP TRIGGER IF EXISTS trg_fiscal_documents_no_delete ON public.fiscal_documents;
CREATE TRIGGER trg_fiscal_documents_no_delete
  BEFORE DELETE ON public.fiscal_documents
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_append_only();

DROP TRIGGER IF EXISTS trg_fiscal_outbox_jobs_no_delete ON public.fiscal_outbox_jobs;
CREATE TRIGGER trg_fiscal_outbox_jobs_no_delete
  BEFORE DELETE ON public.fiscal_outbox_jobs
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_append_only();

DROP TRIGGER IF EXISTS trg_fiscal_obligations_no_delete ON public.fiscal_obligations;
CREATE TRIGGER trg_fiscal_obligations_no_delete
  BEFORE DELETE ON public.fiscal_obligations
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_append_only();

DROP TRIGGER IF EXISTS trg_fiscal_issue_requests_no_delete ON public.fiscal_issue_requests;
CREATE TRIGGER trg_fiscal_issue_requests_no_delete
  BEFORE DELETE ON public.fiscal_issue_requests
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_append_only();

-- Artefatos: conteúdo e hash imutáveis; só retenção/guarda legal podem mudar.
CREATE OR REPLACE FUNCTION public.trg_fiscal_artifacts_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FISCAL_ARTIFACT_IMMUTABLE: artefato fiscal não pode ser removido'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.clinic_id, NEW.document_id, NEW.artifact_kind, NEW.storage_bucket, NEW.storage_path,
      NEW.sha256_hex, NEW.event_type, NEW.event_sequence_no, NEW.created_at)
     IS DISTINCT FROM
     (OLD.clinic_id, OLD.document_id, OLD.artifact_kind, OLD.storage_bucket, OLD.storage_path,
      OLD.sha256_hex, OLD.event_type, OLD.event_sequence_no, OLD.created_at) THEN
    RAISE EXCEPTION 'FISCAL_ARTIFACT_IMMUTABLE: conteúdo do artefato fiscal não pode ser alterado'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_document_artifacts_immutable ON public.fiscal_document_artifacts;
CREATE TRIGGER trg_fiscal_document_artifacts_immutable
  BEFORE UPDATE OR DELETE ON public.fiscal_document_artifacts
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_artifacts_immutable();

-- Documento: identidade imutável, campos "set-once" e transições jurídicas válidas.
CREATE OR REPLACE FUNCTION public.trg_fiscal_documents_identity_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.clinic_id, NEW.obligation_id, NEW.snapshot_id, NEW.fiscal_emitter_id, NEW.environment,
      NEW.model, NEW.serie, NEW.document_number, NEW.issue_request_id, NEW.request_doc_index,
      NEW.substitution_reason_code, NEW.substitution_reason_text, NEW.created_at)
     IS DISTINCT FROM
     (OLD.clinic_id, OLD.obligation_id, OLD.snapshot_id, OLD.fiscal_emitter_id, OLD.environment,
      OLD.model, OLD.serie, OLD.document_number, OLD.issue_request_id, OLD.request_doc_index,
      OLD.substitution_reason_code, OLD.substitution_reason_text, OLD.created_at) THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_IDENTITY_IMMUTABLE' USING ERRCODE = 'check_violation';
  END IF;

  IF (OLD.access_key IS NOT NULL AND NEW.access_key IS DISTINCT FROM OLD.access_key)
     OR (OLD.dps_id_45 IS NOT NULL AND NEW.dps_id_45 IS DISTINCT FROM OLD.dps_id_45)
     OR (OLD.dps_id_42 IS NOT NULL AND NEW.dps_id_42 IS DISTINCT FROM OLD.dps_id_42)
     OR (OLD.supersedes_document_id IS NOT NULL
         AND NEW.supersedes_document_id IS DISTINCT FROM OLD.supersedes_document_id)
     OR (OLD.tomador_tax_id IS NOT NULL AND NEW.tomador_tax_id IS DISTINCT FROM OLD.tomador_tax_id)
     OR (OLD.n_nfse IS NOT NULL AND NEW.n_nfse IS DISTINCT FROM OLD.n_nfse) THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_SET_ONCE_FIELD' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.legal_status IS DISTINCT FROM OLD.legal_status THEN
    IF NOT (
      (OLD.legal_status = 'draft' AND NEW.legal_status IN ('prepared', 'rejected'))
      OR (OLD.legal_status = 'prepared' AND NEW.legal_status IN ('authorized', 'rejected', 'denied', 'contingency_issued'))
      OR (OLD.legal_status = 'contingency_issued' AND NEW.legal_status IN ('authorized', 'rejected', 'denied'))
      OR (OLD.legal_status = 'authorized' AND NEW.legal_status IN ('cancelled', 'superseded'))
    ) THEN
      RAISE EXCEPTION 'FISCAL_DOCUMENT_INVALID_TRANSITION: % -> %', OLD.legal_status, NEW.legal_status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_documents_identity_guard ON public.fiscal_documents;
CREATE TRIGGER trg_fiscal_documents_identity_guard
  BEFORE UPDATE ON public.fiscal_documents
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_documents_identity_guard();

-- -----------------------------------------------------------------------------
-- 11. Vínculo unidade→emitente e lote atômico de vínculos de catálogo
-- -----------------------------------------------------------------------------
/**
 * Troca (ou encerra, com p_new_emitter_id nulo) o emitente vigente da unidade.
 * Recusa se houver documento da unidade em processamento com o emitente atual.
 */
CREATE OR REPLACE FUNCTION public.hub_fiscal_switch_unit_emitter(
  p_clinic_id uuid,
  p_unit_id uuid,
  p_new_emitter_id uuid,
  p_actor_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current public.fiscal_unit_emitters%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_new_id uuid;
  v_has_current boolean;
BEGIN
  -- Serializa trocas concorrentes da mesma unidade.
  PERFORM pg_advisory_xact_lock(hashtextextended('fiscal_unit_emitter:' || p_clinic_id || ':' || p_unit_id, 0));

  IF NOT EXISTS (SELECT 1 FROM public.units WHERE clinic_id = p_clinic_id AND id = p_unit_id) THEN
    RAISE EXCEPTION 'FISCAL_UNIT_NOT_IN_CLINIC' USING ERRCODE = 'check_violation';
  END IF;
  IF p_new_emitter_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.fiscal_emitters WHERE clinic_id = p_clinic_id AND id = p_new_emitter_id
  ) THEN
    RAISE EXCEPTION 'FISCAL_EMITTER_NOT_IN_CLINIC' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_current FROM public.fiscal_unit_emitters
  WHERE clinic_id = p_clinic_id AND unit_id = p_unit_id AND effective_until IS NULL
  FOR UPDATE;
  v_has_current := FOUND;

  IF v_has_current AND v_current.fiscal_emitter_id = p_new_emitter_id THEN
    RETURN jsonb_build_object('changed', false, 'link', to_jsonb(v_current));
  END IF;
  IF NOT v_has_current AND p_new_emitter_id IS NULL THEN
    RETURN jsonb_build_object('changed', false, 'link', NULL);
  END IF;

  IF v_has_current AND EXISTS (
    SELECT 1
    FROM public.fiscal_documents d
    JOIN public.fiscal_obligations o ON o.clinic_id = d.clinic_id AND o.id = d.obligation_id
    WHERE d.clinic_id = p_clinic_id AND o.unit_id = p_unit_id
      AND d.fiscal_emitter_id = v_current.fiscal_emitter_id
      AND d.legal_status = 'prepared'
      AND d.transmission_status IN ('queued', 'signing', 'transmitting', 'unknown_outcome')
      AND d.created_at > v_now - interval '1 day'
  ) THEN
    RAISE EXCEPTION 'FISCAL_UNIT_HAS_IN_FLIGHT_DOCUMENTS: conclua ou recupere as emissões em andamento'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_has_current THEN
    UPDATE public.fiscal_unit_emitters SET effective_until = v_now
    WHERE id = v_current.id;
  END IF;

  IF p_new_emitter_id IS NOT NULL THEN
    INSERT INTO public.fiscal_unit_emitters (
      clinic_id, unit_id, fiscal_emitter_id, effective_from, created_by_user_id
    ) VALUES (
      p_clinic_id, p_unit_id, p_new_emitter_id, v_now, p_actor_user_id
    )
    RETURNING id INTO v_new_id;
  END IF;

  RETURN jsonb_build_object(
    'changed', true,
    'closed_link_id', v_current.id,
    'link', (SELECT to_jsonb(u) FROM public.fiscal_unit_emitters u WHERE u.id = v_new_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_switch_unit_emitter(uuid, uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_switch_unit_emitter(uuid, uuid, uuid, uuid) TO service_role;

/**
 * Upsert atômico de vínculos de catálogo (tudo ou nada).
 * p_items: [{ "target": "service"|"product"|"group", "id": uuid, "binding_mode": "specific"|"defer",
 *             "fiscal_tax_profile_id": uuid|null }]
 * Vínculo vigente equivalente é mantido; diferente é encerrado e substituído.
 */
CREATE OR REPLACE FUNCTION public.hub_fiscal_batch_upsert_catalog_links(
  p_clinic_id uuid,
  p_fiscal_emitter_id uuid,
  p_items jsonb,
  p_actor_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item jsonb;
  v_target text;
  v_target_id uuid;
  v_mode text;
  v_profile uuid;
  v_existing public.fiscal_catalog_links%ROWTYPE;
  v_close timestamptz := clock_timestamp();
  v_open timestamptz := v_close + interval '1 millisecond';
  v_created integer := 0;
  v_unchanged integer := 0;
  v_ids uuid[] := ARRAY[]::uuid[];
  v_new_id uuid;
  v_has_existing boolean;
BEGIN
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'FISCAL_BATCH_EMPTY' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION 'FISCAL_BATCH_TOO_LARGE' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.fiscal_emitters WHERE clinic_id = p_clinic_id AND id = p_fiscal_emitter_id
  ) THEN
    RAISE EXCEPTION 'FISCAL_EMITTER_NOT_IN_CLINIC' USING ERRCODE = 'check_violation';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_target := v_item->>'target';
    v_target_id := (v_item->>'id')::uuid;
    v_mode := COALESCE(v_item->>'binding_mode', 'specific');
    v_profile := NULLIF(v_item->>'fiscal_tax_profile_id', '')::uuid;
    IF v_target NOT IN ('service', 'product', 'group') THEN
      RAISE EXCEPTION 'FISCAL_BATCH_TARGET_INVALID: %', v_target USING ERRCODE = 'check_violation';
    END IF;

    SELECT * INTO v_existing FROM public.fiscal_catalog_links
    WHERE clinic_id = p_clinic_id AND fiscal_emitter_id = p_fiscal_emitter_id
      AND effective_until IS NULL
      AND CASE v_target
        WHEN 'service' THEN hub_service_type_id = v_target_id
        WHEN 'product' THEN hub_inventory_item_id = v_target_id
        ELSE hub_service_group_id = v_target_id
      END
    FOR UPDATE;
    v_has_existing := FOUND;

    IF v_has_existing AND v_existing.binding_mode = v_mode
       AND v_existing.fiscal_tax_profile_id IS NOT DISTINCT FROM v_profile THEN
      v_unchanged := v_unchanged + 1;
      v_ids := v_ids || v_existing.id;
      CONTINUE;
    END IF;

    IF v_has_existing THEN
      UPDATE public.fiscal_catalog_links
      SET effective_until = v_close, updated_at = v_close
      WHERE id = v_existing.id;
    END IF;

    INSERT INTO public.fiscal_catalog_links (
      clinic_id, fiscal_emitter_id, fiscal_tax_profile_id, binding_mode,
      hub_service_type_id, hub_inventory_item_id, hub_service_group_id,
      effective_from, created_by_user_id
    ) VALUES (
      p_clinic_id, p_fiscal_emitter_id, v_profile, v_mode,
      CASE WHEN v_target = 'service' THEN v_target_id END,
      CASE WHEN v_target = 'product' THEN v_target_id END,
      CASE WHEN v_target = 'group' THEN v_target_id END,
      v_open, p_actor_user_id
    )
    RETURNING id INTO v_new_id;
    v_ids := v_ids || v_new_id;
    v_created := v_created + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'created', v_created,
    'unchanged', v_unchanged,
    'count', v_created + v_unchanged,
    'link_ids', to_jsonb(v_ids)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_batch_upsert_catalog_links(uuid, uuid, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_batch_upsert_catalog_links(uuid, uuid, jsonb, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 12. View de leitura (unidade, valores, tomador, status de exibição)
-- -----------------------------------------------------------------------------
-- display_status NÃO altera o dado: documentos legados "prepared" cujo job falhou de forma
-- permanente aparecem como rejeitados pendentes de conciliação.
CREATE OR REPLACE VIEW public.fiscal_documents_overview
WITH (security_invoker = true) AS
SELECT
  d.id,
  d.clinic_id,
  o.unit_id,
  d.fiscal_emitter_id,
  d.obligation_id,
  d.snapshot_id,
  d.issue_request_id,
  d.request_doc_index,
  d.environment,
  d.model,
  d.serie,
  d.document_number,
  d.access_key,
  d.n_nfse,
  d.dps_id_42,
  d.legal_status,
  d.transmission_status,
  d.event_status,
  d.is_live,
  d.supersedes_document_id,
  sub.id AS superseded_by_document_id,
  d.hub_guardian_id,
  d.tomador_kind,
  d.tomador_tax_id,
  d.tomador_name,
  d.last_cstat,
  d.last_xmotivo,
  s.total_gross_cents,
  s.total_item_discount_cents + s.total_header_discount_cents AS total_discount_cents,
  s.total_net_cents,
  j.id AS outbox_job_id,
  j.status AS job_status,
  j.last_error_sanitized AS job_last_error,
  EXISTS (
    SELECT 1 FROM public.fiscal_document_artifacts a
    WHERE a.clinic_id = d.clinic_id AND a.document_id = d.id AND a.artifact_kind = 'event_xml'
  ) AS has_event_xml,
  EXISTS (
    SELECT 1 FROM public.fiscal_document_artifacts a
    WHERE a.clinic_id = d.clinic_id AND a.document_id = d.id AND a.artifact_kind = 'authorized_xml'
  ) AS has_authorized_xml,
  CASE
    WHEN d.legal_status = 'prepared' AND j.status = 'failed_permanent' THEN 'rejected_unreconciled'
    WHEN d.legal_status = 'prepared' AND d.transmission_status = 'unknown_outcome' THEN 'unknown_outcome'
    WHEN d.legal_status = 'prepared' THEN 'processing'
    ELSE d.legal_status
  END AS display_status,
  d.created_at,
  d.updated_at
FROM public.fiscal_documents d
JOIN public.fiscal_obligations o
  ON o.clinic_id = d.clinic_id AND o.id = d.obligation_id
JOIN public.fiscal_allocation_snapshots s
  ON s.clinic_id = d.clinic_id AND s.id = d.snapshot_id
LEFT JOIN LATERAL (
  SELECT jj.id, jj.status, jj.last_error_sanitized
  FROM public.fiscal_outbox_jobs jj
  WHERE jj.clinic_id = d.clinic_id AND jj.document_id = d.id AND jj.kind = 'transmit_document'
  ORDER BY jj.created_at DESC
  LIMIT 1
) j ON true
LEFT JOIN LATERAL (
  SELECT dd.id FROM public.fiscal_documents dd
  WHERE dd.clinic_id = d.clinic_id AND dd.supersedes_document_id = d.id
    AND dd.legal_status NOT IN ('rejected', 'denied')
  ORDER BY dd.created_at DESC
  LIMIT 1
) sub ON true;

REVOKE ALL ON public.fiscal_documents_overview FROM anon, authenticated;
GRANT SELECT ON public.fiscal_documents_overview TO service_role;

COMMENT ON VIEW public.fiscal_documents_overview IS
  'Leitura de documentos fiscais com unidade, valores, tomador e status de exibição. Não altera dados históricos.';

-- -----------------------------------------------------------------------------
-- 13. Listagem escopada (unidade, filtros, paginação e contadores no servidor)
-- -----------------------------------------------------------------------------
-- status_group é derivado de display_status; needs_attention marca documentos que exigem ação
-- (evento em aberto ou cancelado/substituído sem o XML do evento). Os contadores usam os
-- mesmos filtros da lista, exceto a situação, para alimentar os chips da tela.
CREATE OR REPLACE FUNCTION public.hub_fiscal_list_documents(
  p_clinic_id uuid,
  p_unit_id uuid,
  p_filters jsonb,
  p_limit integer,
  p_offset integer
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_model text := nullif(btrim(v_filters->>'model'), '');
  v_status text := coalesce(nullif(btrim(v_filters->>'status'), ''), 'all');
  v_emitter_raw text := nullif(btrim(v_filters->>'emitter_id'), '');
  v_document_raw text := nullif(btrim(v_filters->>'document_id'), '');
  v_from_raw text := nullif(btrim(v_filters->>'from'), '');
  v_to_raw text := nullif(btrim(v_filters->>'to'), '');
  v_q text := lower(nullif(btrim(v_filters->>'q'), ''));
  v_q_digits text;
  v_emitter uuid;
  v_document uuid;
  v_from date;
  v_to date;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 0), 500);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_result jsonb;
BEGIN
  IF p_clinic_id IS NULL THEN
    RAISE EXCEPTION 'FISCAL_FILTER_INVALID: clinic_id' USING ERRCODE = 'check_violation';
  END IF;
  IF v_status NOT IN ('all', 'authorized', 'pending', 'cancelled', 'rejected', 'other') THEN
    RAISE EXCEPTION 'FISCAL_FILTER_INVALID: status' USING ERRCODE = 'check_violation';
  END IF;
  IF v_model IS NOT NULL AND v_model NOT IN ('nfse', 'nfce', 'nfe') THEN
    RAISE EXCEPTION 'FISCAL_FILTER_INVALID: model' USING ERRCODE = 'check_violation';
  END IF;
  IF v_emitter_raw IS NOT NULL THEN
    IF v_emitter_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'FISCAL_FILTER_INVALID: emitter_id' USING ERRCODE = 'check_violation';
    END IF;
    v_emitter := v_emitter_raw::uuid;
  END IF;
  IF v_document_raw IS NOT NULL THEN
    IF v_document_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'FISCAL_FILTER_INVALID: document_id' USING ERRCODE = 'check_violation';
    END IF;
    v_document := v_document_raw::uuid;
  END IF;
  IF v_from_raw IS NOT NULL THEN
    IF v_from_raw !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'FISCAL_FILTER_INVALID: from' USING ERRCODE = 'check_violation';
    END IF;
    v_from := v_from_raw::date;
  END IF;
  IF v_to_raw IS NOT NULL THEN
    IF v_to_raw !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'FISCAL_FILTER_INVALID: to' USING ERRCODE = 'check_violation';
    END IF;
    v_to := v_to_raw::date;
  END IF;
  IF v_from IS NOT NULL AND v_to IS NOT NULL AND v_from > v_to THEN
    RAISE EXCEPTION 'FISCAL_FILTER_INVALID: period' USING ERRCODE = 'check_violation';
  END IF;
  v_q_digits := nullif(regexp_replace(coalesce(v_q, ''), '\D', '', 'g'), '');
  IF v_q_digits IS NOT NULL AND length(v_q_digits) < 3 THEN
    v_q_digits := NULL;
  END IF;

  WITH base AS (
    SELECT
      v.*,
      e.legal_name AS emitter_legal_name,
      e.cnpj AS emitter_cnpj,
      CASE
        WHEN v.display_status = 'authorized' THEN 'authorized'
        WHEN v.display_status IN ('cancelled', 'superseded') THEN 'cancelled'
        WHEN v.display_status IN ('rejected', 'denied') THEN 'rejected'
        WHEN v.display_status IN ('draft', 'processing', 'unknown_outcome', 'rejected_unreconciled', 'contingency_issued')
          THEN 'pending'
        ELSE 'other'
      END AS status_group,
      (
        v.event_status IN (
          'cancel_queued', 'cancel_transmitting', 'cancel_unknown',
          'substitute_queued', 'substitute_transmitting', 'substitute_unknown'
        )
        OR (v.legal_status IN ('cancelled', 'superseded') AND NOT v.has_event_xml)
      ) AS needs_attention
    FROM public.fiscal_documents_overview v
    LEFT JOIN public.fiscal_emitters e
      ON e.clinic_id = v.clinic_id AND e.id = v.fiscal_emitter_id
    WHERE v.clinic_id = p_clinic_id
      AND (p_unit_id IS NULL OR v.unit_id = p_unit_id)
      AND (v_model IS NULL OR v.model = v_model)
      AND (v_emitter IS NULL OR v.fiscal_emitter_id = v_emitter)
      AND (v_document IS NULL OR v.id = v_document)
      AND (v_from IS NULL OR (v.created_at AT TIME ZONE 'America/Sao_Paulo')::date >= v_from)
      AND (v_to IS NULL OR (v.created_at AT TIME ZONE 'America/Sao_Paulo')::date <= v_to)
      AND (
        v_q IS NULL
        OR position(v_q IN lower(coalesce(v.access_key, ''))) > 0
        OR position(v_q IN lower(coalesce(v.n_nfse, ''))) > 0
        OR position(v_q IN coalesce(v.document_number::text, '')) > 0
        OR position(v_q IN lower(coalesce(v.tomador_name, ''))) > 0
        OR position(v_q IN lower(coalesce(e.legal_name, ''))) > 0
        OR position(v_q IN lower(coalesce(e.trade_name, ''))) > 0
        OR (v_q_digits IS NOT NULL AND (
          position(v_q_digits IN coalesce(v.tomador_tax_id, '')) > 0
          OR position(v_q_digits IN coalesce(e.cnpj, '')) > 0
          OR position(v_q_digits IN coalesce(v.access_key, '')) > 0
        ))
      )
  ),
  filtered AS (
    SELECT * FROM base b
    WHERE v_status = 'all'
      OR (v_status = 'pending' AND (b.status_group = 'pending' OR b.needs_attention))
      OR (v_status <> 'pending' AND b.status_group = v_status)
  ),
  page AS (
    SELECT * FROM filtered
    ORDER BY created_at DESC, id DESC
    LIMIT v_limit OFFSET v_offset
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM filtered),
    'total_net_cents', (SELECT coalesce(sum(total_net_cents), 0) FROM filtered),
    'limit', v_limit,
    'offset', v_offset,
    'counters', (
      SELECT jsonb_build_object(
        'all', count(*),
        'authorized', count(*) FILTER (WHERE status_group = 'authorized'),
        'pending', count(*) FILTER (WHERE status_group = 'pending' OR needs_attention),
        'cancelled', count(*) FILTER (WHERE status_group = 'cancelled'),
        'rejected', count(*) FILTER (WHERE status_group = 'rejected'),
        'other', count(*) FILTER (WHERE status_group = 'other')
      )
      FROM base
    ),
    'documents', coalesce(
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC, p.id DESC) FROM page p),
      '[]'::jsonb
    )
  )
  INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_list_documents(uuid, uuid, jsonb, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_list_documents(uuid, uuid, jsonb, integer, integer) TO service_role;

-- Contadores do painel (/status), no mesmo escopo de unidade da listagem.
CREATE OR REPLACE FUNCTION public.hub_fiscal_status_counters(p_clinic_id uuid, p_unit_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH docs AS (
    SELECT (public.hub_fiscal_list_documents(p_clinic_id, p_unit_id, '{}'::jsonb, 0, 0))->'counters' AS c
  )
  SELECT jsonb_build_object(
    'emitters_configured', (
      SELECT count(DISTINCT e.id)
      FROM public.fiscal_emitters e
      WHERE e.clinic_id = p_clinic_id
        AND e.onboarding_status IN ('homologation_ready', 'homologation_validated')
        AND (
          p_unit_id IS NULL
          OR EXISTS (
            SELECT 1 FROM public.fiscal_unit_emitters ue
            WHERE ue.clinic_id = e.clinic_id AND ue.fiscal_emitter_id = e.id AND ue.unit_id = p_unit_id
              AND ue.validity_period @> now()
          )
        )
    ),
    'documents_authorized', ((SELECT c FROM docs)->>'authorized')::bigint,
    'documents_pending', ((SELECT c FROM docs)->>'pending')::bigint,
    'documents_rejected', ((SELECT c FROM docs)->>'rejected')::bigint,
    'pending_actions_open', (
      SELECT count(*)
      FROM public.fiscal_pending_actions pa
      LEFT JOIN public.fiscal_obligations o
        ON o.clinic_id = pa.clinic_id AND o.id = pa.obligation_id
      LEFT JOIN public.fiscal_documents d
        ON d.clinic_id = pa.clinic_id AND d.id = pa.document_id
      LEFT JOIN public.fiscal_obligations od
        ON od.clinic_id = d.clinic_id AND od.id = d.obligation_id
      WHERE pa.clinic_id = p_clinic_id
        AND pa.status = 'open'
        AND (p_unit_id IS NULL OR coalesce(o.unit_id, od.unit_id) = p_unit_id)
    ),
    'external_documents_recorded', (
      SELECT count(*)
      FROM public.fiscal_documents_overview v
      WHERE v.clinic_id = p_clinic_id
        AND v.legal_status = 'externally_validated'
        AND (p_unit_id IS NULL OR v.unit_id = p_unit_id)
    )
  );
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_status_counters(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_status_counters(uuid, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 14. Aprovação atômica de versão de perfil (com vigência futura)
-- -----------------------------------------------------------------------------
-- Encerra a versão aprovada anterior e libera a nova na mesma transação, serializada
-- por perfil. Vigência: max(effective_from do rascunho, now()). Com vigência futura, a
-- anterior continua aprovada até a data de início da nova (sem lacuna de cobertura).
-- Os códigos são revalidados pelo trigger trg_fiscal_tax_profile_version_guard.
CREATE OR REPLACE FUNCTION public.hub_fiscal_approve_tax_profile_version(
  p_clinic_id uuid,
  p_profile_id uuid,
  p_version_id uuid,
  p_actor_user_id uuid,
  p_accountant_reference text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_version public.fiscal_tax_profile_versions%ROWTYPE;
  v_from timestamptz;
  v_now timestamptz := now();
  v_closed uuid[];
BEGIN
  PERFORM 1 FROM public.fiscal_tax_profiles
  WHERE clinic_id = p_clinic_id AND id = p_profile_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FISCAL_TAX_PROFILE_NOT_FOUND: perfil % não pertence à clínica', p_profile_id
      USING ERRCODE = 'no_data_found';
  END IF;

  SELECT * INTO v_version FROM public.fiscal_tax_profile_versions
  WHERE clinic_id = p_clinic_id AND fiscal_tax_profile_id = p_profile_id AND id = p_version_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FISCAL_TAX_PROFILE_VERSION_NOT_FOUND: versão % não encontrada', p_version_id
      USING ERRCODE = 'no_data_found';
  END IF;
  IF v_version.approval_status <> 'draft' THEN
    RAISE EXCEPTION 'FISCAL_TAX_PROFILE_VERSION_NOT_DRAFT: somente rascunhos podem ser aprovados'
      USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.fiscal_tax_profile_versions
    WHERE clinic_id = p_clinic_id AND fiscal_tax_profile_id = p_profile_id
      AND approval_status = 'approved' AND effective_from > v_now
  ) THEN
    RAISE EXCEPTION 'FISCAL_TAX_PROFILE_FUTURE_VERSION_PENDING: já existe versão aprovada com vigência futura'
      USING ERRCODE = 'check_violation';
  END IF;

  v_from := GREATEST(v_version.effective_from, v_now);

  IF v_from <= v_now THEN
    WITH closed AS (
      UPDATE public.fiscal_tax_profile_versions
      SET approval_status = 'superseded', effective_until = v_now, has_valid_tax_codes = false
      WHERE clinic_id = p_clinic_id AND fiscal_tax_profile_id = p_profile_id
        AND approval_status = 'approved' AND effective_until IS NULL
      RETURNING id
    )
    SELECT array_agg(id) INTO v_closed FROM closed;
  ELSE
    WITH closed AS (
      UPDATE public.fiscal_tax_profile_versions
      SET effective_until = v_from
      WHERE clinic_id = p_clinic_id AND fiscal_tax_profile_id = p_profile_id
        AND approval_status = 'approved'
        AND (effective_until IS NULL OR effective_until > v_from)
      RETURNING id
    )
    SELECT array_agg(id) INTO v_closed FROM closed;
  END IF;

  UPDATE public.fiscal_tax_profile_versions
  SET approval_status = 'approved',
      has_valid_tax_codes = true,
      approved_by_user_id = p_actor_user_id,
      approved_at = v_now,
      accountant_reference = COALESCE(NULLIF(btrim(p_accountant_reference), ''), accountant_reference),
      effective_from = v_from,
      effective_until = NULL
  WHERE id = p_version_id
  RETURNING * INTO v_version;

  UPDATE public.fiscal_tax_profiles SET updated_at = v_now
  WHERE clinic_id = p_clinic_id AND id = p_profile_id;

  RETURN jsonb_build_object(
    'version', to_jsonb(v_version),
    'scheduled', v_from > v_now,
    'closed_version_ids', COALESCE(to_jsonb(v_closed), '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_approve_tax_profile_version(uuid, uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_approve_tax_profile_version(uuid, uuid, uuid, uuid, text) TO service_role;

-- -----------------------------------------------------------------------------
-- 15. Aprovação atômica da configuração tributária do emitente (homologação)
-- -----------------------------------------------------------------------------
-- Encerra a configuração vigente e libera o rascunho na mesma transação, serializada
-- por emitente. A coerência com o regime (opSimpNac, regApTribSN, totTrib, série) é
-- validada pelo trigger trg_fiscal_emitter_config_approval_guard.
CREATE OR REPLACE FUNCTION public.hub_fiscal_approve_emitter_config(
  p_clinic_id uuid,
  p_config_id uuid,
  p_actor_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_config public.fiscal_emitter_config_versions%ROWTYPE;
  v_now timestamptz := now();
  v_closed uuid[];
BEGIN
  SELECT * INTO v_config FROM public.fiscal_emitter_config_versions
  WHERE clinic_id = p_clinic_id AND id = p_config_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FISCAL_CONFIG_NOT_FOUND: configuração % não pertence à clínica', p_config_id
      USING ERRCODE = 'no_data_found';
  END IF;

  PERFORM 1 FROM public.fiscal_emitters
  WHERE clinic_id = p_clinic_id AND id = v_config.fiscal_emitter_id
  FOR UPDATE;

  SELECT * INTO v_config FROM public.fiscal_emitter_config_versions
  WHERE id = p_config_id
  FOR UPDATE;
  IF v_config.approval_status <> 'draft' THEN
    RAISE EXCEPTION 'FISCAL_CONFIG_NOT_DRAFT: somente rascunhos podem ser aprovados'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_config.environment <> 'homologation' THEN
    RAISE EXCEPTION 'FISCAL_HOMOLOG_ONLY: configuração de produção bloqueada nesta fase'
      USING ERRCODE = 'check_violation';
  END IF;

  WITH closed AS (
    UPDATE public.fiscal_emitter_config_versions
    SET approval_status = 'superseded', effective_until = v_now
    WHERE clinic_id = p_clinic_id AND fiscal_emitter_id = v_config.fiscal_emitter_id
      AND environment = 'homologation' AND approval_status = 'approved' AND effective_until IS NULL
    RETURNING id
  )
  SELECT array_agg(id) INTO v_closed FROM closed;

  UPDATE public.fiscal_emitter_config_versions
  SET approval_status = 'approved',
      approved_by_user_id = p_actor_user_id,
      approved_at = v_now,
      effective_from = v_now,
      effective_until = NULL
  WHERE id = p_config_id
  RETURNING * INTO v_config;

  RETURN jsonb_build_object(
    'config', to_jsonb(v_config),
    'closed_config_ids', COALESCE(to_jsonb(v_closed), '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_approve_emitter_config(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_approve_emitter_config(uuid, uuid, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 16. Superfície da API: nada fiscal acessível por anon/authenticated
-- -----------------------------------------------------------------------------
-- No Supabase, os default privileges concedem ALL/EXECUTE diretamente a anon e authenticated;
-- REVOKE ... FROM PUBLIC não remove esses grants. Sem isto, qualquer portador da chave pública
-- chamaria as RPCs SECURITY DEFINER via /rest/v1/rpc (ignorando RLS). Só o backend
-- (service_role) acessa o módulo fiscal. Inclui objetos das migrations 195–201.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig, p.proname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname LIKE '%fiscal%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    IF r.proname LIKE 'hub\_fiscal\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
    END IF;
  END LOOP;

  FOR r IN
    SELECT c.oid::regclass AS rel, c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname LIKE 'fiscal%' AND c.relkind IN ('r', 'v', 'm', 'S')
  LOOP
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, anon, authenticated', r.rel);
    IF r.relkind = 'S' THEN
      EXECUTE format('GRANT USAGE, SELECT, UPDATE ON SEQUENCE %s TO service_role', r.rel);
    ELSE
      EXECUTE format('GRANT ALL ON %s TO service_role', r.rel);
    END IF;
    IF r.relkind = 'r' THEN
      EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', r.rel);
    END IF;
  END LOOP;
END $$;
