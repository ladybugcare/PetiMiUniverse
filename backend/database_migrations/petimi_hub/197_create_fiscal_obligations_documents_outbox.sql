-- =============================================================================
-- 197_create_fiscal_obligations_documents_outbox.sql
-- DEV-FISCAL-001 / Fatia 3 — RASCUNHO PARA APROVAÇÃO (ADR-F02 / ADR-F05)
-- STATUS: NÃO APLICAR até aprovação formal.
-- Alinhamento G-03: snapshots consomem header_discount_applied / net_amount_at_sale /
-- complementary receivables sem recalcular desconto via float da comanda.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.fiscal_obligations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  unit_id uuid NOT NULL REFERENCES public.units(id),
  fiscal_emitter_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment IN ('homologation', 'production')),
  model text NOT NULL CHECK (model IN ('nfse', 'nfce', 'nfe')),
  operation_nature text NOT NULL CHECK (operation_nature IN (
    'service_execution', 'retail_sale', 'package_purchase', 'package_redemption'
  )),
  source_origin text NOT NULL CHECK (source_origin IN (
    'comanda_checkout', 'receivable', 'manual_panel', 'background_job', 'package_event'
  )),
  obligation_status text NOT NULL DEFAULT 'draft',
  comanda_id uuid,
  receivable_id uuid,
  parent_receivable_id uuid,
  complementary_of_obligation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_obligations_emitter_fk
    FOREIGN KEY (clinic_id, fiscal_emitter_id)
    REFERENCES public.fiscal_emitters (clinic_id, id),
  UNIQUE (clinic_id, id)
);

CREATE INDEX IF NOT EXISTS idx_fiscal_obligations_receivable
  ON public.fiscal_obligations (clinic_id, receivable_id)
  WHERE receivable_id IS NOT NULL;

COMMENT ON COLUMN public.fiscal_obligations.parent_receivable_id IS
  'Recebível pai quando a obrigação cobre cobrança complementar (G-03).';

-- Cobertura anti-duplicidade por item/evento tributável (cross-revisão / cross-obrigação)
CREATE TABLE IF NOT EXISTS public.fiscal_obligation_coverages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  obligation_id uuid NOT NULL,
  fiscal_emitter_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment IN ('homologation', 'production')),
  model text NOT NULL CHECK (model IN ('nfse', 'nfce', 'nfe')),
  operation_nature text NOT NULL,
  taxable_item_kind text NOT NULL CHECK (taxable_item_kind IN (
    'comanda_item', 'receivable_line', 'package_purchase', 'package_redemption'
  )),
  taxable_item_id uuid NOT NULL,
  fingerprint text NOT NULL,
  snapshot_revision_no integer NOT NULL DEFAULT 1,
  document_id uuid,
  is_live boolean NOT NULL DEFAULT true,
  has_unknown_outcome boolean NOT NULL DEFAULT false,
  supersedes_coverage_id uuid,
  request_origin text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_obligation_coverages_obligation_fk
    FOREIGN KEY (clinic_id, obligation_id)
    REFERENCES public.fiscal_obligations (clinic_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_coverage_live_item
  ON public.fiscal_obligation_coverages (
    clinic_id, fiscal_emitter_id, environment, model, taxable_item_kind, taxable_item_id
  )
  WHERE is_live = true;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_coverage_live_or_unknown
  ON public.fiscal_obligation_coverages (clinic_id, fingerprint)
  WHERE is_live = true OR has_unknown_outcome = true;

-- Snapshots imutáveis (descontos alinhados a G-03)
CREATE TABLE IF NOT EXISTS public.fiscal_allocation_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  obligation_id uuid NOT NULL,
  revision_no integer NOT NULL CHECK (revision_no > 0),
  receivable_id uuid,
  net_amount_at_sale_cents bigint NOT NULL,
  header_discount_applied_cents bigint NOT NULL DEFAULT 0,
  total_gross_cents bigint NOT NULL,
  total_item_discount_cents bigint NOT NULL,
  total_header_discount_cents bigint NOT NULL,
  total_net_cents bigint NOT NULL,
  frozen_at timestamptz,
  supersedes_snapshot_id uuid,
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_allocation_snapshots_obligation_fk
    FOREIGN KEY (clinic_id, obligation_id)
    REFERENCES public.fiscal_obligations (clinic_id, id),
  UNIQUE (clinic_id, obligation_id, revision_no),
  UNIQUE (clinic_id, id),
  CONSTRAINT fiscal_allocation_snapshots_conservation
    CHECK (
      total_gross_cents - total_item_discount_cents - total_header_discount_cents = total_net_cents
    )
);

COMMENT ON COLUMN public.fiscal_allocation_snapshots.header_discount_applied_cents IS
  'Espelho de hub_receivables.header_discount_applied em centavos (G-03). Fonte canônica pós-faturamento.';

CREATE TABLE IF NOT EXISTS public.fiscal_allocation_snapshot_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  line_id text NOT NULL,
  target_model text NOT NULL CHECK (target_model IN ('nfse', 'nfce')),
  gross_cents bigint NOT NULL,
  item_discount_cents bigint NOT NULL,
  header_discount_cents bigint NOT NULL,
  net_cents bigint NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  CONSTRAINT fiscal_allocation_snapshot_lines_snapshot_fk
    FOREIGN KEY (clinic_id, snapshot_id)
    REFERENCES public.fiscal_allocation_snapshots (clinic_id, id),
  CONSTRAINT fiscal_allocation_snapshot_lines_conservation
    CHECK (gross_cents - item_discount_cents - header_discount_cents = net_cents)
);

CREATE TABLE IF NOT EXISTS public.fiscal_payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  target_model text NOT NULL CHECK (target_model IN ('nfse', 'nfce')),
  method text NOT NULL,
  allocated_effective_cents bigint NOT NULL,
  explicitly_bound boolean NOT NULL DEFAULT false,
  t_pag_code_candidate text,
  t_pag_rule_status text NOT NULL
    CHECK (t_pag_rule_status IN ('standard_sefaz', 'pending_accountant_approval')),
  CONSTRAINT fiscal_payment_allocations_snapshot_fk
    FOREIGN KEY (clinic_id, snapshot_id)
    REFERENCES public.fiscal_allocation_snapshots (clinic_id, id)
);

-- Trigger de imutabilidade após freeze
CREATE OR REPLACE FUNCTION public.trg_fiscal_snapshot_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.frozen_at IS NOT NULL THEN
      RAISE EXCEPTION 'fiscal snapshot imutável após frozen_at (ADR-F02)';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.frozen_at IS NOT NULL THEN
    RAISE EXCEPTION 'fiscal snapshot imutável após frozen_at (ADR-F02)';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_allocation_snapshots_immutable ON public.fiscal_allocation_snapshots;
CREATE TRIGGER trg_fiscal_allocation_snapshots_immutable
  BEFORE UPDATE OR DELETE ON public.fiscal_allocation_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_snapshot_immutable();

-- Linhas e alocações de pagamento: imutáveis quando o snapshot pai está congelado
CREATE OR REPLACE FUNCTION public.trg_fiscal_snapshot_child_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_frozen timestamptz;
  v_snapshot_id uuid;
BEGIN
  v_snapshot_id := COALESCE(NEW.snapshot_id, OLD.snapshot_id);
  SELECT frozen_at INTO v_frozen
  FROM public.fiscal_allocation_snapshots
  WHERE id = v_snapshot_id;
  IF v_frozen IS NOT NULL THEN
    RAISE EXCEPTION 'fiscal snapshot child imutável após frozen_at do pai (ADR-F02)';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiscal_allocation_snapshot_lines_immutable ON public.fiscal_allocation_snapshot_lines;
CREATE TRIGGER trg_fiscal_allocation_snapshot_lines_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.fiscal_allocation_snapshot_lines
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_snapshot_child_immutable();

DROP TRIGGER IF EXISTS trg_fiscal_payment_allocations_immutable ON public.fiscal_payment_allocations;
CREATE TRIGGER trg_fiscal_payment_allocations_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.fiscal_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiscal_snapshot_child_immutable();

-- Documentos
CREATE TABLE IF NOT EXISTS public.fiscal_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  obligation_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  fiscal_emitter_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment IN ('homologation', 'production')),
  model text NOT NULL CHECK (model IN ('nfse', 'nfce', 'nfe')),
  serie text NOT NULL,
  document_number text NOT NULL,
  access_key text,
  dps_id_45 text,
  dps_id_42 text,
  legal_status text NOT NULL DEFAULT 'draft',
  transmission_status text NOT NULL DEFAULT 'not_started',
  event_status text NOT NULL DEFAULT 'none',
  is_live boolean NOT NULL DEFAULT true,
  supersedes_document_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_documents_obligation_fk
    FOREIGN KEY (clinic_id, obligation_id)
    REFERENCES public.fiscal_obligations (clinic_id, id),
  UNIQUE (clinic_id, id),
  UNIQUE (clinic_id, fiscal_emitter_id, environment, model, serie, document_number)
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_documents_access_key
  ON public.fiscal_documents (clinic_id, access_key)
  WHERE access_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_fiscal_documents_live_per_obligation
  ON public.fiscal_documents (clinic_id, obligation_id)
  WHERE is_live = true;

CREATE TABLE IF NOT EXISTS public.fiscal_transmission_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  document_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  fencing_token bigint NOT NULL,
  worker_id text NOT NULL,
  http_status integer,
  outcome text NOT NULL,
  error_sanitized text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_transmission_attempts_document_fk
    FOREIGN KEY (clinic_id, document_id)
    REFERENCES public.fiscal_documents (clinic_id, id),
  UNIQUE (clinic_id, document_id, attempt_no)
);

CREATE TABLE IF NOT EXISTS public.fiscal_document_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  document_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'e101101', 'e105102', '110111', '110112', 'inutilizacao'
  )),
  sequence_no integer NOT NULL CHECK (sequence_no > 0),
  fencing_token bigint NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_document_events_document_fk
    FOREIGN KEY (clinic_id, document_id)
    REFERENCES public.fiscal_documents (clinic_id, id),
  UNIQUE (clinic_id, document_id, event_type, sequence_no)
);

CREATE TABLE IF NOT EXISTS public.fiscal_document_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  document_id uuid NOT NULL,
  artifact_kind text NOT NULL CHECK (artifact_kind IN (
    'signed_xml', 'authorized_xml', 'aux_pdf', 'event_xml'
  )),
  storage_bucket text NOT NULL DEFAULT 'hub-fiscal-documents',
  storage_path text NOT NULL,
  sha256_hex text NOT NULL,
  retention_policy_code text NOT NULL DEFAULT 'legal_default',
  retention_years integer NOT NULL DEFAULT 6 CHECK (retention_years > 0),
  retain_until date,
  legal_hold_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_document_artifacts_document_fk
    FOREIGN KEY (clinic_id, document_id)
    REFERENCES public.fiscal_documents (clinic_id, id)
);

CREATE TABLE IF NOT EXISTS public.fiscal_outbox_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  fiscal_emitter_id uuid NOT NULL,
  document_id uuid,
  event_id uuid,
  kind text NOT NULL CHECK (kind IN (
    'transmit_document', 'recover_unknown', 'transmit_event',
    'sync_contingency', 'deliver_customer_artifact'
  )),
  status text NOT NULL DEFAULT 'pending',
  idempotency_key text NOT NULL,
  fencing_token bigint NOT NULL DEFAULT 0,
  attempt_no integer NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,
  worker_id text,
  payload_hash text NOT NULL,
  last_error_sanitized text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_fiscal_outbox_pending
  ON public.fiscal_outbox_jobs (status, lease_expires_at)
  WHERE status IN ('pending', 'leased');

COMMENT ON TABLE public.fiscal_outbox_jobs IS
  'Outbox durável (ADR-F05). Protocolo: reservar identidade fiscal (serie/número) + inserir documento prepared + enfileirar job NA MESMA TX antes de qualquer HTTP governamental. Recovery: SELECT ... FOR UPDATE SKIP LOCKED em pending/leased expirado; unknown_outcome → recover_unknown.';

COMMENT ON COLUMN public.fiscal_outbox_jobs.fencing_token IS
  'Token monotônico por job. Conclusão com token stale é rejeitada (anti split-brain após reinício).';

COMMENT ON COLUMN public.fiscal_documents.document_number IS
  'Identidade fiscal reservada ANTES da transmissão. Em unknown_outcome é proibido incrementar nDPS/nNF.';

CREATE TABLE IF NOT EXISTS public.fiscal_pending_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  obligation_id uuid,
  document_id uuid,
  code text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

-- RLS fail-closed (sem policies → nega anon/authenticated; service_role bypassa)
ALTER TABLE public.fiscal_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_obligation_coverages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_allocation_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_allocation_snapshot_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_transmission_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_document_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_document_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_outbox_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_pending_actions ENABLE ROW LEVEL SECURITY;
