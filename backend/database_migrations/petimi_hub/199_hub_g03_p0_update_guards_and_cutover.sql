-- PetMi Hub — G-03 P0 follow-up: guards de UPDATE + trava de cutover
-- Independente do módulo Fiscal (195–198 permanecem em pending_approval_fiscal/).
-- Sem backfill destrutivo; sem alterar dados históricos.
-- NÃO recria corpos de RPCs da 194 — apenas flag + triggers + helper de assert.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1) Flag operacional de cutover (pausa escritas financeiras sem redeploy)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hub_ops_flags (
  flag_key text PRIMARY KEY,
  flag_value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NULL
);

INSERT INTO public.hub_ops_flags (flag_key, flag_value)
VALUES ('financial_writes_paused', 'off')
ON CONFLICT (flag_key) DO NOTHING;

COMMENT ON TABLE public.hub_ops_flags IS
  'Flags operacionais Hub (ex.: financial_writes_paused=on durante cutover G-03).';

REVOKE ALL ON TABLE public.hub_ops_flags FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.hub_ops_flags TO service_role;

CREATE OR REPLACE FUNCTION public.hub_assert_financial_writes_enabled()
RETURNS void
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.hub_ops_flags
    WHERE flag_key = 'financial_writes_paused'
      AND lower(flag_value) IN ('on', 'true', '1', 'yes')
  ) THEN
    RAISE EXCEPTION 'FINANCIAL_WRITES_PAUSED: escritas financeiras pausadas para cutover/manutenção'
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.hub_assert_financial_writes_enabled() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_assert_financial_writes_enabled() TO service_role;

-- ---------------------------------------------------------------------------
-- 2) Guard de UPDATE destrutivo em linhas
--    Bypass transacional: SET LOCAL hub.allow_receivable_line_mutation = 'on'
--    (devoluções/ajustes legítimos via RPC devem setar o GUC quando necessário)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hub_trg_prevent_destructive_receivable_line_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('hub.allow_receivable_line_mutation', true) = 'on' THEN
    RETURN NEW;
  END IF;

  IF NEW.line_total IS DISTINCT FROM OLD.line_total
     OR NEW.quantity IS DISTINCT FROM OLD.quantity
     OR NEW.unit_sale_amount IS DISTINCT FROM OLD.unit_sale_amount
     OR NEW.unit_cost_amount IS DISTINCT FROM OLD.unit_cost_amount
     OR NEW.hub_inventory_item_id IS DISTINCT FROM OLD.hub_inventory_item_id
     OR NEW.hub_inventory_lot_id IS DISTINCT FROM OLD.hub_inventory_lot_id
     OR NEW.line_kind IS DISTINCT FROM OLD.line_kind
  THEN
    IF NOT public.hub_is_pure_pending_receivable(OLD.receivable_id) THEN
      RAISE EXCEPTION
        'RECEIVABLE_LINE_UPDATE_FORBIDDEN: Não é permitido alterar quantidade/valores de linha após pagamentos, devoluções ou ajustes. Use Devolução, Estorno ou Cancelamento.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_hub_receivable_lines_prevent_destructive_update ON public.hub_receivable_lines;
CREATE TRIGGER trg_hub_receivable_lines_prevent_destructive_update
  BEFORE UPDATE ON public.hub_receivable_lines
  FOR EACH ROW
  EXECUTE FUNCTION public.hub_trg_prevent_destructive_receivable_line_update();

-- ---------------------------------------------------------------------------
-- 3) Guard de UPDATE no snapshot de cabeçalho do recebível
--    Sempre permite: status, final_amount, returned_amount, cancel_rebill, datas/notas
--    (necessários para devolução/estorno/cancelamento legítimos).
--    Protege: original_amount, net_amount_at_sale, header_discount_applied
--    Bypass: SET LOCAL hub.allow_receivable_header_mutation = 'on'
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hub_trg_prevent_destructive_receivable_header_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('hub.allow_receivable_header_mutation', true) = 'on' THEN
    RETURN NEW;
  END IF;

  IF NEW.original_amount IS DISTINCT FROM OLD.original_amount
     OR NEW.net_amount_at_sale IS DISTINCT FROM OLD.net_amount_at_sale
     OR COALESCE(NEW.header_discount_applied, 0) IS DISTINCT FROM COALESCE(OLD.header_discount_applied, 0)
  THEN
    IF NOT public.hub_is_pure_pending_receivable(OLD.id) THEN
      RAISE EXCEPTION
        'RECEIVABLE_HEADER_UPDATE_FORBIDDEN: original_amount / net_amount_at_sale / header_discount_applied são imutáveis após vínculo financeiro.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_hub_receivables_prevent_destructive_header_update ON public.hub_receivables;
CREATE TRIGGER trg_hub_receivables_prevent_destructive_header_update
  BEFORE UPDATE ON public.hub_receivables
  FOR EACH ROW
  EXECUTE FUNCTION public.hub_trg_prevent_destructive_receivable_header_update();

COMMIT;
