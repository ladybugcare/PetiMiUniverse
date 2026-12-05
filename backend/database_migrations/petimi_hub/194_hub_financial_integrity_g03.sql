-- PetMi Hub — Correção P0 de Integridade Financeira (G-03 — frente independente do Fiscal).
-- Pré-requisitos: 008, 035, 039, 039a, 044, 050, 077, 143, 145, 162, 164, 165, 166, 172, 174, 182, 186, 190, 193.
-- 100% aditiva para dados históricos: NÃO reescreve nem corrige valores históricos automaticamente.
--
-- Ordem canônica de locks (anti-deadlock):
--   1. pg_advisory_xact_lock (chave de idempotência)
--   2. hub_comandas (FOR UPDATE)
--   3. hub_guardians (FOR UPDATE, quando envolve customer_credit)
--   4. hub_receivables (FOR UPDATE, ordenado por id ASC)
--   5. hub_payments (FOR UPDATE, ordenado por id ASC)
--   6. hub_receivable_lines (FOR UPDATE, ordenado por id ASC)
--   7. hub_inventory_lots (FOR UPDATE, ordenado por id ASC)

-- ============================================================================
-- 1. Chaves compostas multi-tenant + colunas aditivas (parent_receivable_id,
--    header_discount_applied, payment_id em credit_movements)
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uniq_hub_receivables_clinic_id_id'
  ) THEN
    ALTER TABLE public.hub_receivables
      ADD CONSTRAINT uniq_hub_receivables_clinic_id_id UNIQUE (clinic_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uniq_hub_payments_clinic_id_id'
  ) THEN
    ALTER TABLE public.hub_payments
      ADD CONSTRAINT uniq_hub_payments_clinic_id_id UNIQUE (clinic_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uniq_hub_comandas_clinic_id_id'
  ) THEN
    ALTER TABLE public.hub_comandas
      ADD CONSTRAINT uniq_hub_comandas_clinic_id_id UNIQUE (clinic_id, id);
  END IF;
END $$;

ALTER TABLE public.hub_receivables
  ADD COLUMN IF NOT EXISTS parent_receivable_id uuid,
  ADD COLUMN IF NOT EXISTS header_discount_applied numeric(14, 2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'hub_receivables_parent_not_self_check'
  ) THEN
    ALTER TABLE public.hub_receivables
      ADD CONSTRAINT hub_receivables_parent_not_self_check
      CHECK (parent_receivable_id IS NULL OR parent_receivable_id <> id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'hub_receivables_header_discount_applied_check'
  ) THEN
    ALTER TABLE public.hub_receivables
      ADD CONSTRAINT hub_receivables_header_discount_applied_check
      CHECK (header_discount_applied >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_hub_receivables_parent_same_clinic'
  ) THEN
    ALTER TABLE public.hub_receivables
      ADD CONSTRAINT fk_hub_receivables_parent_same_clinic
      FOREIGN KEY (clinic_id, parent_receivable_id)
      REFERENCES public.hub_receivables (clinic_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_hub_receivables_parent_receivable
  ON public.hub_receivables (clinic_id, parent_receivable_id)
  WHERE parent_receivable_id IS NOT NULL;

COMMENT ON COLUMN public.hub_receivables.parent_receivable_id IS
  'G-03: recebível original vinculado quando este título é uma cobrança complementar (mesma clínica).';
COMMENT ON COLUMN public.hub_receivables.header_discount_applied IS
  'G-03: parcela do desconto de cabeçalho da comanda efetivamente aplicada na emissão deste recebível (exclui desconto por item e ajustes posteriores).';

ALTER TABLE public.hub_customer_credit_movements
  ADD COLUMN IF NOT EXISTS payment_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_hub_credit_movements_payment_same_clinic'
  ) THEN
    ALTER TABLE public.hub_customer_credit_movements
      ADD CONSTRAINT fk_hub_credit_movements_payment_same_clinic
      FOREIGN KEY (clinic_id, payment_id)
      REFERENCES public.hub_payments (clinic_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_customer_credit_payment_dir
  ON public.hub_customer_credit_movements (clinic_id, payment_id, direction)
  WHERE payment_id IS NOT NULL;

COMMENT ON COLUMN public.hub_customer_credit_movements.payment_id IS
  'G-03: pagamento vinculado (ownership multi-tenant + unicidade por direção anti-duplicação 2x).';

-- ============================================================================
-- 2. Tabela de idempotência atômica multi-operação (dinheiro, crédito, estoque)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.hub_financial_idempotency_requests (
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (operation IN (
    'add_line',
    'complementary_receivable',
    'remove_line',
    'cancel_receivable',
    'resolve_comanda_cancellation',
    'add_comanda_extras',
    'reverse_preventive',
    'update_series_discount'
  )),
  idempotency_key uuid NOT NULL,
  resource_id uuid,
  payload_hash text NOT NULL,
  response jsonb NOT NULL,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, operation, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_hub_financial_idempotency_resource
  ON public.hub_financial_idempotency_requests (clinic_id, operation, resource_id, created_at DESC);

COMMENT ON TABLE public.hub_financial_idempotency_requests IS
  'G-03: registro transacional de idempotência obrigatória com validação de SHA-256 do payload.';

-- ============================================================================
-- 3. Proteção estrutural contra exclusão destrutiva de linhas de recebível
--    (ON DELETE RESTRICT em product_return_events + trigger explícito via GUC)
-- ============================================================================

DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_constraint c
  JOIN pg_attribute a
    ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
  WHERE c.conrelid = 'public.hub_product_return_events'::regclass
    AND c.contype = 'f'
    AND a.attname = 'receivable_line_id'
  LIMIT 1;

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.hub_product_return_events DROP CONSTRAINT %I', v_conname);
  END IF;

  ALTER TABLE public.hub_product_return_events
    ADD CONSTRAINT fk_hub_product_return_events_line_restrict
    FOREIGN KEY (receivable_line_id)
    REFERENCES public.hub_receivable_lines(id)
    ON DELETE RESTRICT;
END $$;

CREATE OR REPLACE FUNCTION public.hub_is_pure_pending_receivable(p_receivable_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.hub_receivables r
    WHERE r.id = p_receivable_id
      AND r.status = 'pending'
      AND COALESCE(r.returned_amount, 0) <= 0.009
      AND NOT EXISTS (
        SELECT 1 FROM public.hub_payments p WHERE p.receivable_id = r.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.hub_financial_adjustments a WHERE a.receivable_id = r.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.hub_product_return_events e WHERE e.receivable_id = r.id
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.hub_is_clinical_consumption_line(
  p_clinic_id uuid,
  p_line_id uuid,
  p_comanda_item_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    p_comanda_item_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.hub_comanda_items ci
      WHERE ci.id = p_comanda_item_id
        AND ci.clinic_id = p_clinic_id
        AND ci.origin_type IN ('vaccination', 'deworming', 'medication_product')
    )
  ) OR (
    p_comanda_item_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.hub_stock_movements sm
      WHERE sm.clinic_id = p_clinic_id
        AND sm.movement_type = 'encounter_out'
        AND sm.reference_id = p_comanda_item_id
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.hub_stock_movements sm2
      WHERE sm2.clinic_id = p_clinic_id
        AND sm2.movement_type = 'sale_out'
        AND (
          (sm2.reference_type = 'hub_comanda_item' AND sm2.reference_id = p_comanda_item_id)
          OR (sm2.reference_type = 'hub_receivable_line' AND sm2.reference_id = p_line_id)
        )
    )
  );
$$;

-- Trigger anti-hard-delete: NÃO usa pg_trigger_depth() como bypass isolado.
-- Exige explicitamente GUC transacional local 'hub.allow_receivable_line_delete' = 'on'
-- (setada apenas dentro de hub_remove_receivable_line_atomic) + estado pending puro + linha avulsa.
CREATE OR REPLACE FUNCTION public.hub_prevent_destructive_receivable_line_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec public.hub_receivables%ROWTYPE;
BEGIN
  SELECT * INTO v_rec
  FROM public.hub_receivables
  WHERE id = OLD.receivable_id;

  -- Se o recebível pai não existe mais (ex.: CASCADE de exclusão da clínica inteira), permite.
  IF NOT FOUND THEN
    RETURN OLD;
  END IF;

  IF current_setting('hub.allow_receivable_line_delete', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION
      'RECEIVABLE_LINE_DELETE_FORBIDDEN: Exclusão direta de linha de recebível bloqueada. Use a operação transacional autorizada (ou Devolução/Estorno/Cancelamento).'
      USING ERRCODE = 'P0001';
  END IF;

  IF OLD.comanda_item_id IS NOT NULL OR OLD.source_line_id IS NOT NULL THEN
    RAISE EXCEPTION
      'RECEIVABLE_LINE_DELETE_FORBIDDEN: Linha vinculada a item de comanda ou origem não pode ser excluída definitivamente.'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT public.hub_is_pure_pending_receivable(OLD.receivable_id) THEN
    RAISE EXCEPTION
      'RECEIVABLE_LINE_DELETE_FORBIDDEN: Recebível com pagamento, devolução, ajuste ou status diferente de pending é imutável.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_hub_receivable_lines_prevent_destructive_delete ON public.hub_receivable_lines;
CREATE TRIGGER trg_hub_receivable_lines_prevent_destructive_delete
  BEFORE DELETE ON public.hub_receivable_lines
  FOR EACH ROW
  EXECUTE FUNCTION public.hub_prevent_destructive_receivable_line_delete();

-- ============================================================================
-- 4. Atualização de RPCs existentes:
--    - hub_post_payment (crédito atômico + ordem canônica guardian -> receivable -> payment)
--    - hub_reverse_payment (fim da duplicação 2x de crédito + net_paid_effective)
--    - hub_return_receivable_product_lines (net_paid_effective + bloqueio sellable consumo clínico)
--    - hub_confirm_receivable_product_return (ignora consumo clínico + service_role only)
--    - hub_checkout_comanda_bill (lock comanda -> insert -> lock lots + header_discount_applied + service_role only)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.hub_post_payment(
  p_clinic_id uuid,
  p_receivable_id uuid,
  p_amount numeric,
  p_payment_method text,
  p_created_by_user_id uuid DEFAULT NULL,
  p_cash_session_id uuid DEFAULT NULL,
  p_installments integer DEFAULT 1,
  p_payment_date timestamptz DEFAULT now(),
  p_effective_payment_date timestamptz DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL,
  p_tendered_amount numeric DEFAULT NULL,
  p_change_amount numeric DEFAULT NULL,
  p_posting_kind text DEFAULT 'operational',
  p_payment_timing text DEFAULT 'on_checkout',
  p_correction_reason text DEFAULT NULL,
  p_corrected_by_user_id uuid DEFAULT NULL,
  p_card_fee_rate_percent numeric DEFAULT NULL,
  p_card_fee_amount numeric DEFAULT NULL,
  p_net_amount numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec public.hub_receivables%ROWTYPE;
  v_guardian_id uuid;
  v_credit_balance numeric(14,2);
  v_net_paid numeric(14,2);
  v_remaining numeric(14,2);
  v_amount numeric(14,2);
  v_pay public.hub_payments%ROWTYPE;
  v_status text;
  v_eff timestamptz;
  v_installments integer;
BEGIN
  v_amount := round(p_amount::numeric, 2);
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'Valor inválido' USING ERRCODE = 'P0001';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('hub_post_payment:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
    );
    SELECT * INTO v_pay
    FROM public.hub_payments
    WHERE clinic_id = p_clinic_id
      AND idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      IF v_pay.receivable_id IS DISTINCT FROM p_receivable_id
         OR v_pay.payment_method IS DISTINCT FROM p_payment_method
         OR abs(v_pay.amount - v_amount) > 0.009 THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
          USING ERRCODE = 'P0001';
      END IF;
      v_status := public.hub_recalc_receivable_status(p_receivable_id);
      RETURN jsonb_build_object(
        'ok', true,
        'replayed', true,
        'payment', to_jsonb(v_pay),
        'receivable_status', v_status
      );
    END IF;
  END IF;

  -- Ordem canônica: quando customer_credit, trava hub_guardians ANTES de hub_receivables.
  IF p_payment_method = 'customer_credit' THEN
    SELECT guardian_id INTO v_guardian_id
    FROM public.hub_receivables
    WHERE id = p_receivable_id
      AND clinic_id = p_clinic_id;

    IF v_guardian_id IS NULL THEN
      RAISE EXCEPTION 'Recebível sem tutor — crédito do tutor exige tutor vinculado' USING ERRCODE = 'P0001';
    END IF;

    PERFORM 1
    FROM public.hub_guardians
    WHERE id = v_guardian_id
      AND clinic_id = p_clinic_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Tutor não encontrado nesta clínica' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  -- Lock recebível
  SELECT * INTO v_rec
  FROM public.hub_receivables
  WHERE id = p_receivable_id
    AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recebível não encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_rec.status IN ('cancelled', 'refunded') THEN
    RAISE EXCEPTION 'Recebível não aceita pagamentos neste estado' USING ERRCODE = 'P0001';
  END IF;

  IF v_rec.net_amount_at_sale IS NULL THEN
    PERFORM public.hub_freeze_net_amount_at_sale(p_receivable_id);
    SELECT * INTO v_rec FROM public.hub_receivables WHERE id = p_receivable_id;
  END IF;

  -- Lock payments em ordem estável
  PERFORM 1 FROM public.hub_payments
  WHERE receivable_id = p_receivable_id
  ORDER BY id ASC
  FOR UPDATE;

  v_net_paid := public.hub_net_paid_effective(p_receivable_id);
  v_remaining := round(v_rec.final_amount - v_net_paid, 2);
  IF v_amount > v_remaining + 0.009 THEN
    RAISE EXCEPTION 'Valor excede o saldo em aberto (%)', to_char(v_remaining, 'FM999999990.00')
      USING ERRCODE = 'P0001';
  END IF;

  -- Validação de saldo de crédito sob lock exclusivo do tutor (anti double-spend)
  IF p_payment_method = 'customer_credit' THEN
    IF v_rec.guardian_id IS DISTINCT FROM v_guardian_id THEN
      RAISE EXCEPTION 'Tutor do recebível alterado concorrentemente; tente novamente.' USING ERRCODE = 'P0001';
    END IF;

    SELECT round(COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0), 2)
    INTO v_credit_balance
    FROM public.hub_customer_credit_movements
    WHERE clinic_id = p_clinic_id
      AND guardian_id = v_guardian_id;

    IF v_credit_balance + 0.009 < v_amount THEN
      RAISE EXCEPTION 'Saldo de crédito insuficiente (disponível: R$ %)',
        to_char(GREATEST(0, v_credit_balance), 'FM999999990.00')
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_eff := COALESCE(p_effective_payment_date, p_payment_date, now());
  v_installments := GREATEST(1, LEAST(99, COALESCE(p_installments, 1)));
  IF p_payment_method = 'debit_card' THEN
    v_installments := 1;
  END IF;

  INSERT INTO public.hub_payments (
    clinic_id, receivable_id, cash_session_id, amount, payment_method, installments,
    payment_date, effective_payment_date, notes, created_by_user_id, status, posting_kind,
    idempotency_key, tendered_amount, change_amount, payment_timing, correction_reason,
    corrected_by_user_id, card_fee_rate_percent, card_fee_amount, net_amount
  ) VALUES (
    p_clinic_id, p_receivable_id, p_cash_session_id, v_amount, p_payment_method, v_installments,
    COALESCE(p_payment_date, now()), v_eff, p_notes, p_created_by_user_id, 'posted',
    COALESCE(p_posting_kind, 'operational'), p_idempotency_key, p_tendered_amount, p_change_amount,
    COALESCE(NULLIF(trim(p_payment_timing), ''), 'on_checkout'), p_correction_reason,
    p_corrected_by_user_id, p_card_fee_rate_percent, p_card_fee_amount, p_net_amount
  )
  RETURNING * INTO v_pay;

  -- Consumo atômico do crédito do tutor na MESMA transação (com payment_id único)
  IF p_payment_method = 'customer_credit' THEN
    INSERT INTO public.hub_customer_credit_movements (
      clinic_id, guardian_id, direction, amount, reason,
      comanda_id, receivable_id, payment_id, payment_method, cash_session_id, notes, created_by_user_id
    ) VALUES (
      p_clinic_id, v_guardian_id, 'out', v_amount,
      COALESCE(NULLIF(trim(p_notes), ''), 'Uso de crédito no pagamento do recebível'),
      v_rec.comanda_id, p_receivable_id, v_pay.id, 'customer_credit', NULL,
      'Débito atômico via hub_post_payment', p_created_by_user_id
    );
  END IF;

  v_status := public.hub_recalc_receivable_status(p_receivable_id);

  RETURN jsonb_build_object(
    'ok', true,
    'replayed', false,
    'payment', to_jsonb(v_pay),
    'receivable_status', v_status,
    'credit_consumed', (p_payment_method = 'customer_credit')
  );
EXCEPTION
  WHEN unique_violation THEN
    IF p_idempotency_key IS NOT NULL THEN
      SELECT * INTO v_pay
      FROM public.hub_payments
      WHERE clinic_id = p_clinic_id
        AND idempotency_key = p_idempotency_key
      LIMIT 1;
      IF FOUND THEN
        IF v_pay.receivable_id IS DISTINCT FROM p_receivable_id
           OR v_pay.payment_method IS DISTINCT FROM p_payment_method
           OR abs(v_pay.amount - v_amount) > 0.009 THEN
          RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
            USING ERRCODE = 'P0001';
        END IF;
        v_status := public.hub_recalc_receivable_status(p_receivable_id);
        RETURN jsonb_build_object(
          'ok', true,
          'replayed', true,
          'payment', to_jsonb(v_pay),
          'receivable_status', v_status
        );
      END IF;
    END IF;
    RAISE;
END;
$$;

CREATE OR REPLACE FUNCTION public.hub_reverse_payment(
  p_payment_id uuid,
  p_clinic_id uuid,
  p_user_id uuid,
  p_reason text,
  p_mode text DEFAULT 'payment_reversal',
  p_refund_method text DEFAULT NULL,
  p_refund_effective_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pay public.hub_payments%ROWTYPE;
  v_rec public.hub_receivables%ROWTYPE;
  v_receivable_id uuid;
  v_pay_method text;
  v_guardian_id uuid;
  v_should_credit boolean := false;
  v_adj_id uuid;
  v_adj_type text;
  v_session_status text;
  v_warning text := NULL;
  v_rec_status text;
  v_post_type text;
  v_net_paid numeric(14,2);
  v_projected numeric(14,2);
  v_paid_posted numeric(14,2);
BEGIN
  IF p_mode NOT IN ('payment_reversal', 'refund') THEN
    RAISE EXCEPTION 'mode inválido' USING ERRCODE = 'P0001';
  END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Motivo obrigatório (mín. 3 caracteres)' USING ERRCODE = 'P0001';
  END IF;
  IF p_mode = 'refund' THEN
    IF p_refund_method IS NULL OR p_refund_effective_date IS NULL THEN
      RAISE EXCEPTION 'Reembolso exige refund_method e refund_effective_date' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Lookup sem lock para descobrir recebível, método e tutor (ordem canônica).
  SELECT p.receivable_id, p.payment_method, r.guardian_id
  INTO v_receivable_id, v_pay_method, v_guardian_id
  FROM public.hub_payments p
  JOIN public.hub_receivables r ON r.id = p.receivable_id AND r.clinic_id = p.clinic_id
  WHERE p.id = p_payment_id AND p.clinic_id = p_clinic_id;

  IF v_receivable_id IS NULL THEN
    RAISE EXCEPTION 'Pagamento não encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- Regra exata de crédito (fim do bug 2x e do bug OR indevido):
  --   - payment_reversal de pagamento em customer_credit -> restaura o crédito consumido
  --   - refund com p_refund_method = 'customer_credit' -> credita saldo ao tutor
  --   - refund em Pix/dinheiro de pagamento em customer_credit -> NÃO gera crédito extra
  v_should_credit :=
    (p_mode = 'payment_reversal' AND v_pay_method = 'customer_credit')
    OR (p_mode = 'refund' AND p_refund_method = 'customer_credit');

  IF v_should_credit THEN
    IF v_guardian_id IS NULL THEN
      RAISE EXCEPTION
        'Recebível sem tutor — não é possível estornar/reembolsar em crédito. Escolha Pix, dinheiro ou outra forma.'
        USING ERRCODE = 'P0001';
    END IF;
    PERFORM 1
    FROM public.hub_guardians
    WHERE id = v_guardian_id AND clinic_id = p_clinic_id
    FOR UPDATE;
  END IF;

  -- 1) Lock recebível
  SELECT * INTO v_rec
  FROM public.hub_receivables
  WHERE id = v_receivable_id AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recebível não encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- 2) Lock payments em ordem estável
  PERFORM 1 FROM public.hub_payments
  WHERE receivable_id = v_receivable_id
  ORDER BY id ASC
  FOR UPDATE;

  SELECT * INTO v_pay
  FROM public.hub_payments
  WHERE id = p_payment_id AND clinic_id = p_clinic_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pagamento não encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_pay.status = 'reversed' THEN
    RAISE EXCEPTION 'Pagamento já estornado' USING ERRCODE = 'P0001';
  END IF;

  -- Devolução parcial: usa hub_net_paid_effective (não posted bruto) para impedir saldo/reembolso incoerente.
  IF COALESCE(v_rec.returned_amount, 0) > 0.009 THEN
    v_net_paid := public.hub_net_paid_effective(v_pay.receivable_id);
    v_projected := round(v_net_paid - v_pay.amount, 2);
    IF v_projected < -0.009 OR v_projected < v_rec.final_amount - 0.009 THEN
      RAISE EXCEPTION
        'Há devolução parcial de produtos neste recebível. Não é possível anular/reembolsar este pagamento por completo sem incoerência de saldo. Devolva os itens restantes pela devolução de mercadoria.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_adj_type := CASE WHEN p_mode = 'refund' THEN 'refund' ELSE 'payment_reversal' END;

  INSERT INTO public.hub_financial_adjustments (
    clinic_id, receivable_id, payment_id, adjustment_type, amount, reason,
    created_by_user_id, refund_method, refund_effective_date
  ) VALUES (
    p_clinic_id,
    v_pay.receivable_id,
    v_pay.id,
    v_adj_type,
    v_pay.amount,
    trim(p_reason),
    p_user_id,
    CASE WHEN p_mode = 'refund' THEN p_refund_method ELSE NULL END,
    CASE WHEN p_mode = 'refund' THEN p_refund_effective_date ELSE NULL END
  )
  RETURNING id INTO v_adj_id;

  UPDATE public.hub_payments SET
    status = 'reversed',
    reversed_at = now(),
    reversed_by_user_id = p_user_id,
    reversal_reason = trim(p_reason),
    reversal_mode = p_mode,
    reversal_adjustment_id = v_adj_id
  WHERE id = v_pay.id;

  IF v_pay.payment_method = 'cash' AND v_pay.cash_session_id IS NOT NULL THEN
    SELECT status INTO v_session_status
    FROM public.hub_cash_sessions
    WHERE id = v_pay.cash_session_id AND clinic_id = p_clinic_id;

    IF v_session_status = 'closed' THEN
      v_post_type := CASE WHEN p_mode = 'refund' THEN 'refund_impact' ELSE 'reversal_impact' END;
      INSERT INTO public.hub_cash_session_post_close_adjustments (
        clinic_id, cash_session_id, payment_id, adjustment_id, adjustment_type,
        amount, reason, effective_date, created_by_user_id
      ) VALUES (
        p_clinic_id,
        v_pay.cash_session_id,
        v_pay.id,
        v_adj_id,
        v_post_type,
        v_pay.amount,
        trim(p_reason),
        COALESCE(p_refund_effective_date, (timezone('America/Sao_Paulo', now()))::date),
        p_user_id
      );
      v_warning := 'Pagamento em dinheiro de caixa já fechado; snapshot da sessão preservado — ajuste pós-fechamento registrado.';
    END IF;
  END IF;

  IF v_should_credit THEN
    INSERT INTO public.hub_customer_credit_movements (
      clinic_id, guardian_id, direction, amount, reason,
      comanda_id, receivable_id, payment_id, payment_method, cash_session_id, notes, created_by_user_id
    ) VALUES (
      p_clinic_id, v_rec.guardian_id, 'in', v_pay.amount,
      CASE
        WHEN p_mode = 'refund' THEN 'Reembolso de pagamento: ' || trim(p_reason)
        ELSE 'Estorno de pagamento em crédito: ' || trim(p_reason)
      END,
      v_rec.comanda_id, v_pay.receivable_id, v_pay.id, NULL, NULL,
      CASE
        WHEN p_mode = 'refund' THEN 'Reembolso efetivo em crédito do tutor (atômico)'
        ELSE 'Anulação de pagamento em crédito — saldo restaurado (atômico)'
      END,
      p_user_id
    )
    ON CONFLICT (clinic_id, payment_id, direction) WHERE payment_id IS NOT NULL DO NOTHING;
  END IF;

  v_rec_status := public.hub_recalc_receivable_status(v_pay.receivable_id);

  IF p_mode = 'refund' AND v_rec_status = 'pending' THEN
    v_paid_posted := public.hub_sum_posted_payments(v_pay.receivable_id);
    IF v_paid_posted <= 0.009 THEN
      UPDATE public.hub_receivables
      SET status = 'refunded'
      WHERE id = v_pay.receivable_id
        AND status = 'pending';
      v_rec_status := 'refunded';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'receivable_id', v_pay.receivable_id,
    'receivable_status', v_rec_status,
    'adjustment_id', v_adj_id,
    'reversal_mode', p_mode,
    'credit_restored', v_should_credit,
    'warning', v_warning
  );
END;
$$;

-- Atualiza hub_return_receivable_product_lines:
--   1. Ordem canônica de lock (guardian se customer_credit -> receivable -> payments -> lines)
--   2. Bloqueia sellable em consumo clínico (vaccination/deworming/medication_product / encounter_out)
--   3. balance_due calculado com hub_net_paid_effective
CREATE OR REPLACE FUNCTION public.hub_return_receivable_product_lines(
  p_clinic_id uuid,
  p_receivable_id uuid,
  p_user_id uuid,
  p_reason text,
  p_condition text,
  p_line_ids uuid[],
  p_refund_method text DEFAULT NULL,
  p_refund_effective_date date DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec public.hub_receivables%ROWTYPE;
  v_guardian_id uuid;
  v_line public.hub_receivable_lines%ROWTYPE;
  v_existing public.hub_product_return_events%ROWTYPE;
  v_req public.hub_product_return_requests%ROWTYPE;
  v_payload_hash text;
  v_sorted_ids uuid[];
  v_line_id uuid;
  v_commercial numeric(14,2) := 0;
  v_factor numeric;
  v_net numeric(14,2);
  v_posted numeric(14,2);
  v_line_refunds_before numeric(14,2);
  v_returned_before numeric(14,2);
  v_returned_after numeric(14,2);
  v_final_after numeric(14,2);
  v_overpay_target numeric(14,2);
  v_financial_now numeric(14,2);
  v_adj_id uuid := NULL;
  v_event_id uuid;
  v_mov_id uuid;
  v_restored int := 0;
  v_skipped int := 0;
  v_unsellable int := 0;
  v_status text;
  v_warning text := NULL;
  v_notes text;
  v_open_session uuid;
  v_session_status text;
  v_response jsonb;
  v_line_amounts jsonb := '[]'::jsonb;
  v_alloc numeric(14,2);
  v_pay public.hub_payments%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key obrigatória' USING ERRCODE = 'P0001';
  END IF;
  IF p_condition IS NULL OR p_condition NOT IN ('sellable', 'unsellable') THEN
    RAISE EXCEPTION 'condition inválida (sellable|unsellable)' USING ERRCODE = 'P0001';
  END IF;
  IF p_line_ids IS NULL OR coalesce(array_length(p_line_ids, 1), 0) < 1 THEN
    RAISE EXCEPTION 'Selecione ao menos um produto para devolver' USING ERRCODE = 'P0001';
  END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Motivo obrigatório (mín. 3 caracteres)' USING ERRCODE = 'P0001';
  END IF;

  SELECT array_agg(x ORDER BY x) INTO v_sorted_ids
  FROM (SELECT DISTINCT unnest(p_line_ids) AS x) s;
  IF coalesce(array_length(v_sorted_ids, 1), 0) <> coalesce(array_length(p_line_ids, 1), 0) THEN
    RAISE EXCEPTION 'line_ids contém duplicatas' USING ERRCODE = 'P0001';
  END IF;

  v_payload_hash := md5(
    p_receivable_id::text || '|' || p_condition || '|' ||
    array_to_string(v_sorted_ids::text[], ',') || '|' ||
    coalesce(p_refund_method, '') || '|' ||
    coalesce(p_refund_effective_date::text, '') || '|' ||
    trim(p_reason)
  );

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_req
  FROM public.hub_product_return_requests
  WHERE clinic_id = p_clinic_id
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.receivable_id IS DISTINCT FROM p_receivable_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada em outro recebível'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_req.payload_hash IS DISTINCT FROM v_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_req.response IS NOT NULL THEN
      RETURN v_req.response || jsonb_build_object('replayed', true);
    END IF;
    RAISE EXCEPTION 'Operação idempotente em andamento sem resposta' USING ERRCODE = 'P0001';
  END IF;

  -- Ordem canônica: se houver possibilidade de crédito ao tutor, trava hub_guardians antes de hub_receivables.
  IF p_refund_method = 'customer_credit' THEN
    SELECT guardian_id INTO v_guardian_id
    FROM public.hub_receivables
    WHERE id = p_receivable_id AND clinic_id = p_clinic_id;

    IF v_guardian_id IS NOT NULL THEN
      PERFORM 1
      FROM public.hub_guardians
      WHERE id = v_guardian_id AND clinic_id = p_clinic_id
      FOR UPDATE;
    END IF;
  END IF;

  -- 1) Lock recebível
  SELECT * INTO v_rec
  FROM public.hub_receivables
  WHERE id = p_receivable_id AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recebível não encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_rec.status = 'cancelled' THEN
    RAISE EXCEPTION 'Recebível cancelado — não é possível devolver produtos.' USING ERRCODE = 'P0001';
  END IF;

  v_net := public.hub_resolve_net_amount_at_sale(v_rec);
  IF v_rec.net_amount_at_sale IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.hub_product_return_events e WHERE e.receivable_id = p_receivable_id
    ) AND COALESCE(v_rec.returned_amount, 0) = 0 AND v_rec.final_amount = v_rec.original_amount THEN
      RAISE EXCEPTION
        'Recebível legado sem snapshot confiável de líquido na venda. Bloqueado para devolução automática; revise manualmente.'
        USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.hub_receivables
    SET net_amount_at_sale = v_net
    WHERE id = p_receivable_id AND net_amount_at_sale IS NULL;
    v_rec.net_amount_at_sale := v_net;
  ELSE
    v_net := round(v_rec.net_amount_at_sale, 2);
  END IF;

  -- 2) Lock payments em ordem estável
  PERFORM 1 FROM public.hub_payments
  WHERE receivable_id = p_receivable_id
  ORDER BY id ASC
  FOR UPDATE;

  v_posted := public.hub_sum_posted_payments(p_receivable_id);
  v_line_refunds_before := public.hub_sum_line_refund_adjustments(p_receivable_id);
  v_returned_before := round(COALESCE(v_rec.returned_amount, 0), 2);

  IF v_rec.original_amount > 0.009 THEN
    v_factor := v_net / v_rec.original_amount;
  ELSE
    v_factor := 1;
  END IF;

  -- 3) Lock lines em ordem estável (v_sorted_ids já está ordenado por UUID ASC)
  FOREACH v_line_id IN ARRAY v_sorted_ids LOOP
    SELECT * INTO v_line
    FROM public.hub_receivable_lines
    WHERE id = v_line_id
      AND receivable_id = p_receivable_id
      AND clinic_id = p_clinic_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linha % não encontrada nesta cobrança', v_line_id USING ERRCODE = 'P0002';
    END IF;
    IF v_line.line_kind IS DISTINCT FROM 'product' THEN
      RAISE EXCEPTION 'Só linhas de produto podem ser devolvidas' USING ERRCODE = 'P0001';
    END IF;
    IF v_line.hub_inventory_item_id IS NULL OR v_line.hub_inventory_lot_id IS NULL THEN
      RAISE EXCEPTION 'Produto sem vínculo de estoque — não é possível devolver' USING ERRCODE = 'P0001';
    END IF;

    -- G-03: consumo clínico (vacina, vermífugo, medicação aplicada) NUNCA volta para estoque vendável via devolução de mercadoria.
    IF p_condition = 'sellable' AND public.hub_is_clinical_consumption_line(p_clinic_id, v_line.id, v_line.comanda_item_id) THEN
      RAISE EXCEPTION
        'CLINICAL_CONSUMPTION_NO_SELLABLE_RESTOCK: Item de consumo clínico (vacina/vermífugo/medicação) não pode retornar ao estoque vendável pela devolução de mercadoria. Registre sem reentrada (unsellable) ou estorne financeiramente.'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_existing
    FROM public.hub_product_return_events
    WHERE clinic_id = p_clinic_id AND receivable_line_id = v_line.id;
    IF FOUND THEN
      RAISE EXCEPTION 'Um ou mais itens selecionados já foram devolvidos' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.hub_financial_adjustment_lines al
      WHERE al.receivable_line_id = v_line.id
    ) THEN
      RAISE EXCEPTION 'Linha já possui reembolso comercial registrado' USING ERRCODE = 'P0001';
    END IF;

    v_alloc := round(v_line.line_total * v_factor, 2);
    v_commercial := round(v_commercial + v_alloc, 2);
    v_line_amounts := v_line_amounts || jsonb_build_array(jsonb_build_object(
      'line_id', v_line.id,
      'amount', v_alloc,
      'item_id', v_line.hub_inventory_item_id,
      'lot_id', v_line.hub_inventory_lot_id,
      'qty', v_line.quantity,
      'unit_cost', v_line.unit_cost_amount
    ));
  END LOOP;

  IF round(v_returned_before + v_commercial, 2) > v_net + 0.009 THEN
    RAISE EXCEPTION 'Valor comercial devolvido excede o líquido da venda' USING ERRCODE = 'P0001';
  END IF;

  v_returned_after := round(v_returned_before + v_commercial, 2);
  v_final_after := round(GREATEST(0, v_net - v_returned_after), 2);
  v_overpay_target := round(GREATEST(0, v_posted - v_final_after), 2);
  v_financial_now := round(GREATEST(0, v_overpay_target - v_line_refunds_before), 2);

  IF v_financial_now > 0.009 THEN
    IF p_refund_method IS NULL OR p_refund_effective_date IS NULL THEN
      RAISE EXCEPTION
        'Há valor financeiro a devolver (R$ %). Informe a forma e a data do reembolso.',
        to_char(v_financial_now, 'FM999999990.00')
        USING ERRCODE = 'P0001';
    END IF;
    IF p_refund_method = 'customer_credit' AND v_rec.guardian_id IS NULL THEN
      RAISE EXCEPTION
        'Recebível sem tutor — não é possível reembolsar em crédito. Escolha Pix, dinheiro ou outra forma.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_notes := COALESCE(NULLIF(trim(p_reason), ''), 'Devolução de mercadoria');

  IF v_financial_now > 0.009 THEN
    INSERT INTO public.hub_financial_adjustments (
      clinic_id, receivable_id, payment_id, adjustment_type, amount, reason,
      created_by_user_id, refund_method, refund_effective_date
    ) VALUES (
      p_clinic_id, p_receivable_id, NULL, 'refund', v_financial_now,
      'Devolução de produto: ' || v_notes,
      p_user_id, p_refund_method, p_refund_effective_date
    )
    RETURNING id INTO v_adj_id;

    IF p_refund_method = 'customer_credit' THEN
      INSERT INTO public.hub_customer_credit_movements (
        clinic_id, guardian_id, direction, amount, reason,
        comanda_id, receivable_id, payment_method, cash_session_id, notes, created_by_user_id
      ) VALUES (
        p_clinic_id, v_rec.guardian_id, 'in', v_financial_now,
        'Reembolso por devolução de produto: ' || v_notes,
        v_rec.comanda_id, p_receivable_id, NULL, NULL,
        'Devolução de mercadoria — crédito do tutor', p_user_id
      );
    ELSIF p_refund_method = 'cash' THEN
      IF v_final_after > 0.009 THEN
        SELECT id, status INTO v_open_session, v_session_status
        FROM public.hub_cash_sessions
        WHERE clinic_id = p_clinic_id
          AND unit_id = v_rec.unit_id
          AND status = 'open'
        ORDER BY opened_at DESC
        LIMIT 1;

        IF v_open_session IS NOT NULL THEN
          INSERT INTO public.hub_cash_movements (
            clinic_id, cash_session_id, movement_type, amount, notes,
            created_by_user_id, financial_adjustment_id
          ) VALUES (
            p_clinic_id, v_open_session, 'withdrawal', v_financial_now,
            'Reembolso devolução de produto: ' || v_notes, p_user_id, v_adj_id
          );
        ELSE
          v_warning := 'Reembolso em dinheiro registrado sem sessão de caixa aberta — ajuste a gaveta manualmente se necessário.';
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_adj_id IS NOT NULL THEN
    INSERT INTO public.hub_financial_adjustment_lines (
      clinic_id, adjustment_id, receivable_id, receivable_line_id, amount
    )
    SELECT
      p_clinic_id,
      v_adj_id,
      p_receivable_id,
      (elem->>'line_id')::uuid,
      CASE WHEN v_commercial > 0.009
        THEN round(v_financial_now * ((elem->>'amount')::numeric / v_commercial), 2)
        ELSE 0
      END
    FROM jsonb_array_elements(v_line_amounts) elem;
  END IF;

  FOR v_line IN
    SELECT l.*
    FROM public.hub_receivable_lines l
    WHERE l.id = ANY (v_sorted_ids)
    ORDER BY l.id ASC
  LOOP
    INSERT INTO public.hub_product_return_events (
      clinic_id, receivable_id, receivable_line_id, item_id, lot_id, qty,
      condition, reason, created_by
    ) VALUES (
      p_clinic_id, p_receivable_id, v_line.id, v_line.hub_inventory_item_id, v_line.hub_inventory_lot_id,
      v_line.quantity, p_condition, v_notes, p_user_id
    )
    RETURNING id INTO v_event_id;

    IF p_condition = 'unsellable' THEN
      v_unsellable := v_unsellable + 1;
      CONTINUE;
    END IF;

    BEGIN
      INSERT INTO public.hub_stock_movements (
        clinic_id, item_id, lot_id, movement_type, qty, unit_cost, notes,
        reference_type, reference_id, created_by
      ) VALUES (
        p_clinic_id, v_line.hub_inventory_item_id, v_line.hub_inventory_lot_id,
        'adjustment_in', v_line.quantity, v_line.unit_cost_amount, v_notes,
        'hub_receivable_product_restock', v_line.id, p_user_id
      )
      RETURNING id INTO v_mov_id;
      v_restored := v_restored + 1;
    EXCEPTION
      WHEN unique_violation THEN
        v_skipped := v_skipped + 1;
    END;
  END LOOP;

  UPDATE public.hub_receivables
  SET
    returned_amount = v_returned_after,
    final_amount = v_final_after,
    net_amount_at_sale = COALESCE(net_amount_at_sale, v_net)
  WHERE id = p_receivable_id;

  IF v_final_after <= 0.009 AND v_posted > 0.009 THEN
    FOR v_pay IN
      SELECT * FROM public.hub_payments
      WHERE receivable_id = p_receivable_id AND status = 'posted'
      ORDER BY id ASC
      FOR UPDATE
    LOOP
      UPDATE public.hub_payments SET
        status = 'reversed',
        reversed_at = now(),
        reversed_by_user_id = p_user_id,
        reversal_reason = 'Venda zerada após devolução de produtos: ' || v_notes,
        reversal_mode = 'refund',
        reversal_adjustment_id = v_adj_id
      WHERE id = v_pay.id;
    END LOOP;
    v_posted := 0;

    DELETE FROM public.hub_cash_movements m
    USING public.hub_financial_adjustments a
    WHERE m.financial_adjustment_id = a.id
      AND a.clinic_id = p_clinic_id
      AND a.receivable_id = p_receivable_id
      AND a.adjustment_type = 'refund'
      AND a.refund_method = 'cash'
      AND a.payment_id IS NULL
      AND m.movement_type = 'withdrawal';

    DELETE FROM public.hub_cash_movements m
    WHERE m.movement_type = 'withdrawal'
      AND m.financial_adjustment_id IS NULL
      AND m.notes LIKE 'Reembolso devolução de produto:%'
      AND m.cash_session_id IN (
        SELECT DISTINCT p.cash_session_id
        FROM public.hub_payments p
        WHERE p.receivable_id = p_receivable_id
          AND p.payment_method = 'cash'
          AND p.cash_session_id IS NOT NULL
      )
      AND m.amount IN (
        SELECT a.amount
        FROM public.hub_financial_adjustments a
        WHERE a.clinic_id = p_clinic_id
          AND a.receivable_id = p_receivable_id
          AND a.adjustment_type = 'refund'
          AND a.refund_method = 'cash'
          AND a.payment_id IS NULL
      );
  END IF;

  IF v_final_after <= 0.009 THEN
    IF v_posted > 0.009 OR v_line_refunds_before > 0.009 OR v_financial_now > 0.009
       OR EXISTS (
         SELECT 1 FROM public.hub_payments
         WHERE receivable_id = p_receivable_id AND status = 'reversed'
       )
    THEN
      v_status := 'refunded';
    ELSE
      v_status := 'cancelled';
    END IF;
    UPDATE public.hub_receivables SET status = v_status WHERE id = p_receivable_id;
  ELSE
    v_status := public.hub_recalc_receivable_status(p_receivable_id);
  END IF;

  IF p_condition = 'unsellable' AND v_unsellable > 0 THEN
    v_warning := coalesce(v_warning || ' ', '') ||
      format('Devolução registrada sem reentrada ao disponível (%s linha(s)).', v_unsellable);
  ELSIF v_restored > 0 OR v_skipped > 0 THEN
    v_warning := coalesce(v_warning || ' ', '') ||
      format('Estoque reentrado (%s nova(s), %s já registrada(s)).', v_restored, v_skipped);
  END IF;
  IF v_financial_now > 0.009 THEN
    v_warning := coalesce(v_warning || ' ', '') ||
      format('Reembolso financeiro de R$ %s (comercial devolvido R$ %s).',
        to_char(v_financial_now, 'FM999999990.00'),
        to_char(v_commercial, 'FM999999990.00'));
  ELSIF v_commercial > 0.009 THEN
    v_warning := coalesce(v_warning || ' ', '') ||
      format('Devolução comercial de R$ %s sem reembolso financeiro (saldo a receber ajustado).',
        to_char(v_commercial, 'FM999999990.00'));
  END IF;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'receivable_status', v_status,
    'commercial_returned', v_commercial,
    'refund_amount', v_financial_now,
    'financial_refund', v_financial_now,
    'balance_due', round(GREATEST(0, v_final_after - public.hub_net_paid_effective(p_receivable_id)), 2),
    'final_amount', v_final_after,
    'returned_amount', v_returned_after,
    'adjustment_id', v_adj_id,
    'stock_restored', v_restored,
    'stock_unsellable', v_unsellable,
    'stock_skipped', v_skipped,
    'warning', v_warning
  );

  INSERT INTO public.hub_product_return_requests (
    clinic_id, receivable_id, idempotency_key, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, p_receivable_id, p_idempotency_key, v_payload_hash, v_response, p_user_id
  );

  RETURN v_response;
END;
$$;

CREATE OR REPLACE FUNCTION public.hub_confirm_receivable_product_return(
  p_clinic_id uuid,
  p_receivable_id uuid,
  p_condition text,
  p_reason text DEFAULT NULL,
  p_created_by uuid DEFAULT NULL,
  p_line_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec public.hub_receivables%ROWTYPE;
  v_line public.hub_receivable_lines%ROWTYPE;
  v_existing public.hub_product_return_events%ROWTYPE;
  v_event_id uuid;
  v_mov_id uuid;
  v_restored int := 0;
  v_skipped int := 0;
  v_unsellable int := 0;
  v_clinical_skipped int := 0;
  v_events jsonb := '[]'::jsonb;
  v_notes text;
BEGIN
  IF p_condition IS NULL OR p_condition NOT IN ('sellable', 'unsellable') THEN
    RAISE EXCEPTION 'condition inválida (sellable|unsellable)' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_rec
  FROM public.hub_receivables
  WHERE id = p_receivable_id AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recebível não encontrado' USING ERRCODE = 'P0002';
  END IF;

  v_notes := COALESCE(NULLIF(trim(p_reason), ''), 'Devolução física confirmada');

  FOR v_line IN
    SELECT *
    FROM public.hub_receivable_lines
    WHERE receivable_id = p_receivable_id
      AND clinic_id = p_clinic_id
      AND line_kind = 'product'
      AND hub_inventory_item_id IS NOT NULL
      AND hub_inventory_lot_id IS NOT NULL
      AND quantity > 0
      AND (p_line_ids IS NULL OR id = ANY (p_line_ids))
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    -- G-03: consumo clínico (encounter_out) nunca volta automaticamente ao estoque vendável.
    IF public.hub_is_clinical_consumption_line(p_clinic_id, v_line.id, v_line.comanda_item_id) THEN
      v_clinical_skipped := v_clinical_skipped + 1;
      CONTINUE;
    END IF;

    SELECT * INTO v_existing
    FROM public.hub_product_return_events
    WHERE clinic_id = p_clinic_id
      AND receivable_line_id = v_line.id;

    IF FOUND THEN
      IF v_existing.condition IS DISTINCT FROM p_condition THEN
        RAISE EXCEPTION 'Linha % já devolvida como %', v_line.id, v_existing.condition
          USING ERRCODE = 'P0001';
      END IF;
      v_skipped := v_skipped + 1;
      IF p_condition = 'unsellable' THEN
        v_unsellable := v_unsellable + 1;
      END IF;
      v_events := v_events || jsonb_build_array(jsonb_build_object(
        'id', v_existing.id,
        'receivable_line_id', v_line.id,
        'condition', v_existing.condition,
        'replayed', true
      ));
      CONTINUE;
    END IF;

    INSERT INTO public.hub_product_return_events (
      clinic_id, receivable_id, receivable_line_id, item_id, lot_id, qty,
      condition, reason, created_by
    ) VALUES (
      p_clinic_id, p_receivable_id, v_line.id, v_line.hub_inventory_item_id, v_line.hub_inventory_lot_id,
      v_line.quantity, p_condition, v_notes, p_created_by
    )
    RETURNING id INTO v_event_id;

    IF p_condition = 'unsellable' THEN
      v_unsellable := v_unsellable + 1;
      v_events := v_events || jsonb_build_array(jsonb_build_object(
        'id', v_event_id,
        'receivable_line_id', v_line.id,
        'condition', 'unsellable',
        'replayed', false
      ));
      CONTINUE;
    END IF;

    BEGIN
      INSERT INTO public.hub_stock_movements (
        clinic_id, item_id, lot_id, movement_type, qty, unit_cost, notes,
        reference_type, reference_id, created_by
      ) VALUES (
        p_clinic_id,
        v_line.hub_inventory_item_id,
        v_line.hub_inventory_lot_id,
        'adjustment_in',
        v_line.quantity,
        v_line.unit_cost_amount,
        v_notes,
        'hub_receivable_product_restock',
        v_line.id,
        p_created_by
      )
      RETURNING id INTO v_mov_id;
      v_restored := v_restored + 1;
    EXCEPTION
      WHEN unique_violation THEN
        v_skipped := v_skipped + 1;
        SELECT id INTO v_mov_id
        FROM public.hub_stock_movements
        WHERE clinic_id = p_clinic_id
          AND movement_type = 'adjustment_in'
          AND reference_type = 'hub_receivable_product_restock'
          AND reference_id = v_line.id
        LIMIT 1;
    END;

    v_events := v_events || jsonb_build_array(jsonb_build_object(
      'id', v_event_id,
      'receivable_line_id', v_line.id,
      'condition', 'sellable',
      'movement_id', v_mov_id,
      'replayed', false
    ));
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'restored', v_restored,
    'skipped', v_skipped,
    'unsellable', v_unsellable,
    'clinical_skipped', v_clinical_skipped,
    'events', v_events
  );
END;
$$;

-- Atualiza hub_checkout_comanda_bill:
--   - Trava hub_comandas FOR UPDATE antes (ordem canônica)
--   - Grava header_discount_applied explicitamente
--   - Trava hub_inventory_lots em ordem ASC
--   - SECURITY DEFINER + service_role only
CREATE OR REPLACE FUNCTION public.hub_checkout_comanda_bill(
  p_clinic_id uuid,
  p_comanda_id uuid,
  p_created_by_user_id uuid DEFAULT NULL,
  p_groups jsonb DEFAULT '[]'::jsonb,
  p_stock_outs jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_group jsonb;
  v_line jsonb;
  v_out jsonb;
  v_lot public.hub_inventory_lots%ROWTYPE;
  v_rec_id uuid;
  v_mov_id uuid;
  v_qty numeric(14,4);
  v_available numeric(14,4);
  v_receivable_ids uuid[] := ARRAY[]::uuid[];
  v_movement_ids uuid[] := ARRAY[]::uuid[];
  v_lot_id uuid;
  v_item_id uuid;
  v_unit_cost numeric(12,2);
  v_notes text;
  v_ref_type text;
  v_ref_id uuid;
  v_orig numeric(14,2);
  v_final numeric(14,2);
  v_hdr_disc numeric(14,2);
  v_today date := (timezone('America/Sao_Paulo', now()))::date;
BEGIN
  IF p_groups IS NULL OR jsonb_typeof(p_groups) <> 'array' OR jsonb_array_length(p_groups) = 0 THEN
    RAISE EXCEPTION 'Nenhum grupo de faturamento informado' USING ERRCODE = 'P0001';
  END IF;

  IF p_stock_outs IS NULL OR jsonb_typeof(p_stock_outs) <> 'array' THEN
    p_stock_outs := '[]'::jsonb;
  END IF;

  -- Ordem canônica: trava comanda primeiro (serializa contra desconto/estorno preventivo/cancelamento).
  PERFORM 1
  FROM public.hub_comandas
  WHERE id = p_comanda_id
    AND clinic_id = p_clinic_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comanda não encontrada nesta clínica' USING ERRCODE = 'P0002';
  END IF;

  -- Recebíveis + linhas
  FOR v_group IN SELECT value FROM jsonb_array_elements(p_groups)
  LOOP
    v_orig := round(COALESCE((v_group->>'original_amount')::numeric, 0), 2);
    v_final := round(COALESCE((v_group->>'final_amount')::numeric, 0), 2);
    v_hdr_disc := CASE
      WHEN v_group ? 'header_discount_applied' AND NULLIF(v_group->>'header_discount_applied', '') IS NOT NULL
        THEN round(GREATEST(0, (v_group->>'header_discount_applied')::numeric), 2)
      ELSE round(GREATEST(0, v_orig - v_final), 2)
    END;

    INSERT INTO public.hub_receivables (
      clinic_id, unit_id, guardian_id, source_type, source_id, comanda_id,
      original_amount, final_amount, net_amount_at_sale, header_discount_applied,
      returned_amount, status, due_date, notes
    ) VALUES (
      p_clinic_id,
      NULLIF(v_group->>'unit_id', '')::uuid,
      NULLIF(v_group->>'guardian_id', '')::uuid,
      'manual',
      (v_group->>'source_id')::uuid,
      p_comanda_id,
      v_orig,
      v_final,
      v_final,
      v_hdr_disc,
      0,
      'pending',
      NULLIF(v_group->>'due_date', '')::date,
      NULL
    )
    RETURNING id INTO v_rec_id;

    v_receivable_ids := array_append(v_receivable_ids, v_rec_id);

    IF v_group->'lines' IS NULL OR jsonb_typeof(v_group->'lines') <> 'array' THEN
      RAISE EXCEPTION 'Grupo sem linhas de recebível' USING ERRCODE = 'P0001';
    END IF;

    FOR v_line IN SELECT value FROM jsonb_array_elements(v_group->'lines')
    LOOP
      BEGIN
        INSERT INTO public.hub_receivable_lines (
          clinic_id, receivable_id, comanda_id, comanda_item_id, pet_id,
          line_kind, source_line_id, hub_service_type_id, hub_inventory_item_id,
          hub_inventory_lot_id, description, quantity, unit_sale_amount,
          unit_cost_amount, line_total, sort_order,
          commission_staff_member_id, commission_staff_source, commission_attributed_at,
          commission_rule_id, commission_rule_basis, commission_rule_rate,
          commission_basis_amount, commission_original_amount, commission_accrued_at
        ) VALUES (
          p_clinic_id,
          v_rec_id,
          p_comanda_id,
          NULLIF(v_line->>'comanda_item_id', '')::uuid,
          NULLIF(v_line->>'pet_id', '')::uuid,
          v_line->>'line_kind',
          NULLIF(v_line->>'source_line_id', '')::uuid,
          NULLIF(v_line->>'hub_service_type_id', '')::uuid,
          NULLIF(v_line->>'hub_inventory_item_id', '')::uuid,
          NULLIF(v_line->>'hub_inventory_lot_id', '')::uuid,
          COALESCE(v_line->>'description', ''),
          COALESCE((v_line->>'quantity')::numeric, 1),
          round(COALESCE((v_line->>'unit_sale_amount')::numeric, 0), 2),
          CASE
            WHEN v_line ? 'unit_cost_amount' AND NULLIF(v_line->>'unit_cost_amount', '') IS NOT NULL
              THEN round((v_line->>'unit_cost_amount')::numeric, 2)
            ELSE NULL
          END,
          round(COALESCE((v_line->>'line_total')::numeric, 0), 2),
          COALESCE((v_line->>'sort_order')::smallint, 0),
          NULLIF(v_line->>'commission_staff_member_id', '')::uuid,
          NULLIF(v_line->>'commission_staff_source', ''),
          NULLIF(v_line->>'commission_attributed_at', '')::timestamptz,
          NULLIF(v_line->>'commission_rule_id', '')::uuid,
          NULLIF(v_line->>'commission_rule_basis', ''),
          CASE
            WHEN v_line ? 'commission_rule_rate' AND NULLIF(v_line->>'commission_rule_rate', '') IS NOT NULL
              THEN (v_line->>'commission_rule_rate')::numeric
            ELSE NULL
          END,
          CASE
            WHEN v_line ? 'commission_basis_amount' AND NULLIF(v_line->>'commission_basis_amount', '') IS NOT NULL
              THEN round((v_line->>'commission_basis_amount')::numeric, 2)
            ELSE NULL
          END,
          CASE
            WHEN v_line ? 'commission_original_amount' AND NULLIF(v_line->>'commission_original_amount', '') IS NOT NULL
              THEN round((v_line->>'commission_original_amount')::numeric, 2)
            ELSE NULL
          END,
          NULLIF(v_line->>'commission_accrued_at', '')::timestamptz
        );
      EXCEPTION
        WHEN unique_violation THEN
          IF SQLERRM ILIKE '%uniq_hub_receivable_lines_comanda_item_cover%' THEN
            RAISE EXCEPTION 'COMANDA_ITEM_ALREADY_BILLED' USING ERRCODE = 'P0001';
          END IF;
          RAISE;
      END;
    END LOOP;
  END LOOP;

  -- Trava lotes em ordem estável (ordem canônica: após comanda/recebível/linhas).
  FOR v_lot_id IN
    SELECT DISTINCT (elem->>'lot_id')::uuid AS lot_id
    FROM jsonb_array_elements(p_stock_outs) elem
    WHERE elem->>'lot_id' IS NOT NULL
    ORDER BY 1 ASC
  LOOP
    SELECT * INTO v_lot
    FROM public.hub_inventory_lots
    WHERE id = v_lot_id
      AND clinic_id = p_clinic_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Lote inválido para esta clínica.' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  FOR v_out IN SELECT value FROM jsonb_array_elements(p_stock_outs)
  LOOP
    v_item_id := (v_out->>'item_id')::uuid;
    v_lot_id := (v_out->>'lot_id')::uuid;
    v_qty := COALESCE((v_out->>'qty')::numeric, 0);
    v_unit_cost := CASE
      WHEN v_out ? 'unit_cost' AND NULLIF(v_out->>'unit_cost', '') IS NOT NULL
        THEN round((v_out->>'unit_cost')::numeric, 2)
      ELSE NULL
    END;
    v_notes := NULLIF(v_out->>'notes', '');
    v_ref_type := COALESCE(NULLIF(v_out->>'reference_type', ''), 'hub_comanda_item');
    v_ref_id := (v_out->>'reference_id')::uuid;

    IF v_item_id IS NULL OR v_lot_id IS NULL OR v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Saída de estoque inválida' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_lot
    FROM public.hub_inventory_lots
    WHERE id = v_lot_id AND clinic_id = p_clinic_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Lote inválido para esta clínica.' USING ERRCODE = 'P0001';
    END IF;
    IF v_lot.item_id IS DISTINCT FROM v_item_id THEN
      RAISE EXCEPTION 'Lote não pertence ao item de estoque selecionado.' USING ERRCODE = 'P0001';
    END IF;
    IF v_lot.expiry_date IS NOT NULL AND v_lot.expiry_date < v_today THEN
      RAISE EXCEPTION 'Não é permitido usar lote vencido.' USING ERRCODE = 'P0001';
    END IF;

    SELECT id INTO v_mov_id
    FROM public.hub_stock_movements
    WHERE clinic_id = p_clinic_id
      AND movement_type = 'sale_out'
      AND reference_type = v_ref_type
      AND reference_id = v_ref_id
    LIMIT 1;

    IF FOUND THEN
      CONTINUE;
    END IF;

    SELECT COALESCE(SUM(
      CASE
        WHEN movement_type IN ('initial_in', 'purchase_in', 'adjustment_in') THEN qty
        WHEN movement_type IN ('adjustment_out', 'sale_out', 'encounter_out') THEN -qty
        ELSE 0
      END
    ), 0) INTO v_available
    FROM public.hub_stock_movements
    WHERE clinic_id = p_clinic_id AND lot_id = v_lot_id;

    IF v_available < v_qty THEN
      RAISE EXCEPTION 'Quantidade insuficiente no lote (disponível: %).', trim(to_char(v_available, 'FM999999990.9999'))
        USING ERRCODE = 'P0001';
    END IF;

    BEGIN
      INSERT INTO public.hub_stock_movements (
        clinic_id, item_id, lot_id, movement_type, qty, unit_cost, notes,
        reference_type, reference_id, created_by
      ) VALUES (
        p_clinic_id, v_item_id, v_lot_id, 'sale_out', v_qty, v_unit_cost, v_notes,
        v_ref_type, v_ref_id, p_created_by_user_id
      )
      RETURNING id INTO v_mov_id;
      v_movement_ids := array_append(v_movement_ids, v_mov_id);
    EXCEPTION
      WHEN unique_violation THEN
        IF SQLERRM ILIKE '%uniq_hub_stock_movements_clinic_type_ref%' THEN
          CONTINUE;
        END IF;
        RAISE;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'receivable_ids', to_jsonb(v_receivable_ids),
    'movement_ids', to_jsonb(v_movement_ids)
  );
END;
$$;

-- ============================================================================
-- 5. Novas RPCs atômicas e idempotentes do G-03
-- ============================================================================

-- 5.1 Inclusão de linha (produto ou serviço) em recebível PENDING PURO
CREATE OR REPLACE FUNCTION public.hub_add_receivable_line_atomic(
  p_clinic_id uuid,
  p_receivable_id uuid,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_line_kind text,
  p_description text,
  p_quantity numeric,
  p_unit_sale_amount numeric,
  p_unit_cost_amount numeric DEFAULT NULL,
  p_pet_id uuid DEFAULT NULL,
  p_hub_service_type_id uuid DEFAULT NULL,
  p_hub_inventory_item_id uuid DEFAULT NULL,
  p_hub_inventory_lot_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_created_by_user_id uuid DEFAULT NULL,
  p_commission jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.hub_financial_idempotency_requests%ROWTYPE;
  v_rec public.hub_receivables%ROWTYPE;
  v_line public.hub_receivable_lines%ROWTYPE;
  v_lot public.hub_inventory_lots%ROWTYPE;
  v_available numeric(14,4);
  v_line_total numeric(14,2);
  v_sort smallint;
  v_new_orig numeric(14,2);
  v_new_final numeric(14,2);
  v_new_net numeric(14,2);
  v_today date := (timezone('America/Sao_Paulo', now()))::date;
  v_response jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR NULLIF(trim(COALESCE(p_payload_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key e payload_hash obrigatórios' USING ERRCODE = 'P0001';
  END IF;
  IF p_line_kind NOT IN ('product', 'manual') THEN
    RAISE EXCEPTION 'line_kind inválido (esperado product|manual)' USING ERRCODE = 'P0001';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantidade inválida' USING ERRCODE = 'P0001';
  END IF;
  IF p_unit_sale_amount IS NULL OR p_unit_sale_amount < 0 THEN
    RAISE EXCEPTION 'Valor unitário inválido' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_idem:add_line:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_req
  FROM public.hub_financial_idempotency_requests
  WHERE clinic_id = p_clinic_id
    AND operation = 'add_line'
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_req.response || jsonb_build_object('replayed', true);
  END IF;

  SELECT * INTO v_rec
  FROM public.hub_receivables
  WHERE id = p_receivable_id AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recebível não encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.hub_is_pure_pending_receivable(p_receivable_id) THEN
    RAISE EXCEPTION 'RECEIVABLE_NOT_PURE_PENDING: Recebível com pagamento, devolução, ajuste ou status diferente de pending não pode ser mutado diretamente.'
      USING ERRCODE = 'P0001';
  END IF;

  v_line_total := round(p_quantity * p_unit_sale_amount, 2);

  IF p_line_kind = 'product' THEN
    IF p_hub_inventory_item_id IS NULL OR p_hub_inventory_lot_id IS NULL THEN
      RAISE EXCEPTION 'Produto exige hub_inventory_item_id e hub_inventory_lot_id' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_lot
    FROM public.hub_inventory_lots
    WHERE id = p_hub_inventory_lot_id AND clinic_id = p_clinic_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Lote inválido para esta clínica.' USING ERRCODE = 'P0001';
    END IF;
    IF v_lot.item_id IS DISTINCT FROM p_hub_inventory_item_id THEN
      RAISE EXCEPTION 'Lote não pertence ao produto informado.' USING ERRCODE = 'P0001';
    END IF;
    IF v_lot.expiry_date IS NOT NULL AND v_lot.expiry_date < v_today THEN
      RAISE EXCEPTION 'Não é permitido usar lote vencido.' USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(SUM(
      CASE
        WHEN movement_type IN ('initial_in', 'purchase_in', 'adjustment_in') THEN qty
        WHEN movement_type IN ('adjustment_out', 'sale_out', 'encounter_out') THEN -qty
        ELSE 0
      END
    ), 0) INTO v_available
    FROM public.hub_stock_movements
    WHERE clinic_id = p_clinic_id AND lot_id = p_hub_inventory_lot_id;

    IF v_available < p_quantity THEN
      RAISE EXCEPTION 'Quantidade insuficiente no lote (disponível: %).', trim(to_char(v_available, 'FM999999990.9999'))
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT COALESCE(MAX(sort_order), -1) + 1 INTO v_sort
  FROM public.hub_receivable_lines
  WHERE receivable_id = p_receivable_id;

  INSERT INTO public.hub_receivable_lines (
    clinic_id, receivable_id, comanda_id, comanda_item_id, pet_id,
    line_kind, source_line_id, hub_service_type_id, hub_inventory_item_id, hub_inventory_lot_id,
    description, quantity, unit_sale_amount, unit_cost_amount, line_total, sort_order,
    commission_staff_member_id, commission_staff_source, commission_attributed_at,
    commission_rule_id, commission_rule_basis, commission_rule_rate,
    commission_basis_amount, commission_original_amount, commission_accrued_at
  ) VALUES (
    p_clinic_id, p_receivable_id, v_rec.comanda_id, NULL, p_pet_id,
    p_line_kind, NULL, p_hub_service_type_id, p_hub_inventory_item_id, p_hub_inventory_lot_id,
    trim(p_description), p_quantity, round(p_unit_sale_amount, 2),
    CASE WHEN p_unit_cost_amount IS NOT NULL THEN round(p_unit_cost_amount, 2) ELSE NULL END,
    v_line_total, v_sort,
    NULLIF(p_commission->>'commission_staff_member_id', '')::uuid,
    NULLIF(p_commission->>'commission_staff_source', ''),
    NULLIF(p_commission->>'commission_attributed_at', '')::timestamptz,
    NULLIF(p_commission->>'commission_rule_id', '')::uuid,
    NULLIF(p_commission->>'commission_rule_basis', ''),
    CASE WHEN NULLIF(p_commission->>'commission_rule_rate', '') IS NOT NULL THEN (p_commission->>'commission_rule_rate')::numeric ELSE NULL END,
    CASE WHEN NULLIF(p_commission->>'commission_basis_amount', '') IS NOT NULL THEN round((p_commission->>'commission_basis_amount')::numeric, 2) ELSE NULL END,
    CASE WHEN NULLIF(p_commission->>'commission_original_amount', '') IS NOT NULL THEN round((p_commission->>'commission_original_amount')::numeric, 2) ELSE NULL END,
    NULLIF(p_commission->>'commission_accrued_at', '')::timestamptz
  )
  RETURNING * INTO v_line;

  IF p_line_kind = 'product' THEN
    INSERT INTO public.hub_stock_movements (
      clinic_id, item_id, lot_id, movement_type, qty, unit_cost, notes,
      reference_type, reference_id, created_by
    ) VALUES (
      p_clinic_id, p_hub_inventory_item_id, p_hub_inventory_lot_id, 'sale_out', p_quantity,
      CASE WHEN p_unit_cost_amount IS NOT NULL THEN round(p_unit_cost_amount, 2) ELSE NULL END,
      COALESCE(NULLIF(trim(p_reason), ''), 'Venda direta no recebível'),
      'hub_receivable_line', v_line.id, p_created_by_user_id
    );
  END IF;

  v_new_orig := round(v_rec.original_amount + v_line_total, 2);
  v_new_final := round(v_rec.final_amount + v_line_total, 2);
  v_new_net := round(COALESCE(v_rec.net_amount_at_sale, v_rec.final_amount) + v_line_total, 2);

  UPDATE public.hub_receivables
  SET
    original_amount = v_new_orig,
    final_amount = v_new_final,
    net_amount_at_sale = v_new_net
  WHERE id = p_receivable_id
  RETURNING * INTO v_rec;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'complementary', false,
    'parent_receivable_id', NULL,
    'receivable', to_jsonb(v_rec),
    'line', to_jsonb(v_line)
  );

  INSERT INTO public.hub_financial_idempotency_requests (
    clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, 'add_line', p_idempotency_key, p_receivable_id, p_payload_hash, v_response, p_created_by_user_id
  );

  RETURN v_response;
END;
$$;

-- 5.2 Criação de RECEBÍVEL COMPLEMENTAR a partir de recebível pago/parcial/com vínculo
CREATE OR REPLACE FUNCTION public.hub_create_complementary_receivable_atomic(
  p_clinic_id uuid,
  p_parent_receivable_id uuid,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_line_kind text,
  p_description text,
  p_quantity numeric,
  p_unit_sale_amount numeric,
  p_unit_cost_amount numeric DEFAULT NULL,
  p_pet_id uuid DEFAULT NULL,
  p_hub_service_type_id uuid DEFAULT NULL,
  p_hub_inventory_item_id uuid DEFAULT NULL,
  p_hub_inventory_lot_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_created_by_user_id uuid DEFAULT NULL,
  p_commission jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.hub_financial_idempotency_requests%ROWTYPE;
  v_parent public.hub_receivables%ROWTYPE;
  v_new_rec public.hub_receivables%ROWTYPE;
  v_line public.hub_receivable_lines%ROWTYPE;
  v_lot public.hub_inventory_lots%ROWTYPE;
  v_available numeric(14,4);
  v_line_total numeric(14,2);
  v_today date := (timezone('America/Sao_Paulo', now()))::date;
  v_response jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR NULLIF(trim(COALESCE(p_payload_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key e payload_hash obrigatórios' USING ERRCODE = 'P0001';
  END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Motivo obrigatório para cobrança complementar (mín. 3 caracteres)' USING ERRCODE = 'P0001';
  END IF;
  IF p_line_kind NOT IN ('product', 'manual') THEN
    RAISE EXCEPTION 'line_kind inválido (esperado product|manual)' USING ERRCODE = 'P0001';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantidade inválida' USING ERRCODE = 'P0001';
  END IF;
  IF p_unit_sale_amount IS NULL OR p_unit_sale_amount < 0 THEN
    RAISE EXCEPTION 'Valor unitário inválido' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_idem:complementary_receivable:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_req
  FROM public.hub_financial_idempotency_requests
  WHERE clinic_id = p_clinic_id
    AND operation = 'complementary_receivable'
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_req.response || jsonb_build_object('replayed', true);
  END IF;

  -- Lock recebível pai (somente leitura/validação; não muta seus valores!)
  SELECT * INTO v_parent
  FROM public.hub_receivables
  WHERE id = p_parent_receivable_id AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recebível original não encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_parent.status IN ('cancelled', 'refunded') THEN
    RAISE EXCEPTION 'Recebível cancelado ou reembolsado não aceita cobrança complementar.' USING ERRCODE = 'P0001';
  END IF;

  v_line_total := round(p_quantity * p_unit_sale_amount, 2);

  IF p_line_kind = 'product' THEN
    IF p_hub_inventory_item_id IS NULL OR p_hub_inventory_lot_id IS NULL THEN
      RAISE EXCEPTION 'Produto exige hub_inventory_item_id e hub_inventory_lot_id' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_lot
    FROM public.hub_inventory_lots
    WHERE id = p_hub_inventory_lot_id AND clinic_id = p_clinic_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Lote inválido para esta clínica.' USING ERRCODE = 'P0001';
    END IF;
    IF v_lot.item_id IS DISTINCT FROM p_hub_inventory_item_id THEN
      RAISE EXCEPTION 'Lote não pertence ao produto informado.' USING ERRCODE = 'P0001';
    END IF;
    IF v_lot.expiry_date IS NOT NULL AND v_lot.expiry_date < v_today THEN
      RAISE EXCEPTION 'Não é permitido usar lote vencido.' USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(SUM(
      CASE
        WHEN movement_type IN ('initial_in', 'purchase_in', 'adjustment_in') THEN qty
        WHEN movement_type IN ('adjustment_out', 'sale_out', 'encounter_out') THEN -qty
        ELSE 0
      END
    ), 0) INTO v_available
    FROM public.hub_stock_movements
    WHERE clinic_id = p_clinic_id AND lot_id = p_hub_inventory_lot_id;

    IF v_available < p_quantity THEN
      RAISE EXCEPTION 'Quantidade insuficiente no lote (disponível: %).', trim(to_char(v_available, 'FM999999990.9999'))
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  INSERT INTO public.hub_receivables (
    clinic_id, unit_id, guardian_id, source_type, source_id, comanda_id,
    parent_receivable_id, original_amount, final_amount, net_amount_at_sale,
    header_discount_applied, returned_amount, status, due_date, notes
  ) VALUES (
    p_clinic_id,
    v_parent.unit_id,
    v_parent.guardian_id,
    'manual',
    gen_random_uuid(),
    v_parent.comanda_id,
    v_parent.id,
    v_line_total,
    v_line_total,
    v_line_total,
    0,
    0,
    'pending',
    v_parent.due_date,
    'Cobrança complementar: ' || trim(p_reason)
  )
  RETURNING * INTO v_new_rec;

  INSERT INTO public.hub_receivable_lines (
    clinic_id, receivable_id, comanda_id, comanda_item_id, pet_id,
    line_kind, source_line_id, hub_service_type_id, hub_inventory_item_id, hub_inventory_lot_id,
    description, quantity, unit_sale_amount, unit_cost_amount, line_total, sort_order,
    commission_staff_member_id, commission_staff_source, commission_attributed_at,
    commission_rule_id, commission_rule_basis, commission_rule_rate,
    commission_basis_amount, commission_original_amount, commission_accrued_at
  ) VALUES (
    p_clinic_id, v_new_rec.id, v_parent.comanda_id, NULL, p_pet_id,
    p_line_kind, NULL, p_hub_service_type_id, p_hub_inventory_item_id, p_hub_inventory_lot_id,
    trim(p_description), p_quantity, round(p_unit_sale_amount, 2),
    CASE WHEN p_unit_cost_amount IS NOT NULL THEN round(p_unit_cost_amount, 2) ELSE NULL END,
    v_line_total, 0,
    NULLIF(p_commission->>'commission_staff_member_id', '')::uuid,
    NULLIF(p_commission->>'commission_staff_source', ''),
    NULLIF(p_commission->>'commission_attributed_at', '')::timestamptz,
    NULLIF(p_commission->>'commission_rule_id', '')::uuid,
    NULLIF(p_commission->>'commission_rule_basis', ''),
    CASE WHEN NULLIF(p_commission->>'commission_rule_rate', '') IS NOT NULL THEN (p_commission->>'commission_rule_rate')::numeric ELSE NULL END,
    CASE WHEN NULLIF(p_commission->>'commission_basis_amount', '') IS NOT NULL THEN round((p_commission->>'commission_basis_amount')::numeric, 2) ELSE NULL END,
    CASE WHEN NULLIF(p_commission->>'commission_original_amount', '') IS NOT NULL THEN round((p_commission->>'commission_original_amount')::numeric, 2) ELSE NULL END,
    NULLIF(p_commission->>'commission_accrued_at', '')::timestamptz
  )
  RETURNING * INTO v_line;

  IF p_line_kind = 'product' THEN
    INSERT INTO public.hub_stock_movements (
      clinic_id, item_id, lot_id, movement_type, qty, unit_cost, notes,
      reference_type, reference_id, created_by
    ) VALUES (
      p_clinic_id, p_hub_inventory_item_id, p_hub_inventory_lot_id, 'sale_out', p_quantity,
      CASE WHEN p_unit_cost_amount IS NOT NULL THEN round(p_unit_cost_amount, 2) ELSE NULL END,
      'Cobrança complementar: ' || trim(p_reason),
      'hub_receivable_line', v_line.id, p_created_by_user_id
    );
  END IF;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'complementary', true,
    'parent_receivable_id', v_parent.id,
    'receivable', to_jsonb(v_new_rec),
    'line', to_jsonb(v_line)
  );

  INSERT INTO public.hub_financial_idempotency_requests (
    clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, 'complementary_receivable', p_idempotency_key, v_new_rec.id, p_payload_hash, v_response, p_created_by_user_id
  );

  RETURN v_response;
END;
$$;

-- 5.3 Remoção atômica de linha avulsa em recebível PENDING PURO (único caminho que ativa GUC local)
CREATE OR REPLACE FUNCTION public.hub_remove_receivable_line_atomic(
  p_clinic_id uuid,
  p_receivable_id uuid,
  p_line_id uuid,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_reason text DEFAULT NULL,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.hub_financial_idempotency_requests%ROWTYPE;
  v_rec public.hub_receivables%ROWTYPE;
  v_line public.hub_receivable_lines%ROWTYPE;
  v_remaining_lines int;
  v_sale_out public.hub_stock_movements%ROWTYPE;
  v_stock_restored boolean := false;
  v_new_orig numeric(14,2);
  v_new_final numeric(14,2);
  v_new_net numeric(14,2);
  v_response jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR NULLIF(trim(COALESCE(p_payload_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key e payload_hash obrigatórios' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_idem:remove_line:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_req
  FROM public.hub_financial_idempotency_requests
  WHERE clinic_id = p_clinic_id
    AND operation = 'remove_line'
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_req.response || jsonb_build_object('replayed', true);
  END IF;

  SELECT * INTO v_rec
  FROM public.hub_receivables
  WHERE id = p_receivable_id AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recebível não encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.hub_is_pure_pending_receivable(p_receivable_id) THEN
    RAISE EXCEPTION 'RECEIVABLE_NOT_PURE_PENDING: Só é possível remover linha avulsa de recebível pending sem pagamentos, devoluções ou ajustes. Use Devolução, Estorno ou Cancelamento.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_line
  FROM public.hub_receivable_lines
  WHERE id = p_line_id AND receivable_id = p_receivable_id AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linha não encontrada neste recebível' USING ERRCODE = 'P0002';
  END IF;

  IF v_line.comanda_item_id IS NOT NULL OR v_line.source_line_id IS NOT NULL THEN
    RAISE EXCEPTION 'LINE_NOT_REMOVABLE: Linha originada de comanda ou atendimento não pode ser excluída diretamente. Cancele o recebível para reemissão.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COUNT(*) INTO v_remaining_lines
  FROM public.hub_receivable_lines
  WHERE receivable_id = p_receivable_id AND id <> p_line_id;

  IF v_remaining_lines < 1 THEN
    RAISE EXCEPTION 'LAST_LINE_USE_CANCEL: Não é possível remover a única linha do recebível; use o cancelamento do recebível.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Trava lote antes de alterar estoque se for produto com sale_out comprovado
  IF v_line.line_kind = 'product' AND v_line.hub_inventory_lot_id IS NOT NULL THEN
    PERFORM 1
    FROM public.hub_inventory_lots
    WHERE id = v_line.hub_inventory_lot_id AND clinic_id = p_clinic_id
    FOR UPDATE;
  END IF;

  -- DELETE ocorre ANTES do restock: qualquer FK RESTRICT aborta toda a transação sem inflar estoque.
  PERFORM set_config('hub.allow_receivable_line_delete', 'on', true);
  DELETE FROM public.hub_receivable_lines
  WHERE id = p_line_id AND receivable_id = p_receivable_id AND clinic_id = p_clinic_id;
  PERFORM set_config('hub.allow_receivable_line_delete', 'off', true);

  -- Estorno de estoque SOMENTE se houver sale_out comprovado para esta linha avulsa e zero restock prévio
  IF v_line.line_kind = 'product'
     AND v_line.hub_inventory_item_id IS NOT NULL
     AND v_line.hub_inventory_lot_id IS NOT NULL
  THEN
    SELECT * INTO v_sale_out
    FROM public.hub_stock_movements
    WHERE clinic_id = p_clinic_id
      AND movement_type = 'sale_out'
      AND reference_type = 'hub_receivable_line'
      AND reference_id = v_line.id
    LIMIT 1;

    IF FOUND AND NOT EXISTS (
      SELECT 1 FROM public.hub_stock_movements
      WHERE clinic_id = p_clinic_id
        AND movement_type = 'adjustment_in'
        AND reference_id = v_line.id
        AND reference_type IN ('hub_receivable_product_restock', 'hub_receivable_line_removed')
    ) THEN
      INSERT INTO public.hub_stock_movements (
        clinic_id, item_id, lot_id, movement_type, qty, unit_cost, notes,
        reference_type, reference_id, created_by
      ) VALUES (
        p_clinic_id, v_line.hub_inventory_item_id, v_line.hub_inventory_lot_id,
        'adjustment_in', v_line.quantity, v_sale_out.unit_cost,
        COALESCE(NULLIF(trim(p_reason), ''), 'Remoção de linha avulsa em recebível pendente'),
        'hub_receivable_line_removed', v_line.id, p_user_id
      );
      v_stock_restored := true;
    END IF;
  END IF;

  v_new_orig := round(GREATEST(0, v_rec.original_amount - v_line.line_total), 2);
  v_new_final := round(GREATEST(0, v_rec.final_amount - v_line.line_total), 2);
  v_new_net := round(GREATEST(0, COALESCE(v_rec.net_amount_at_sale, v_rec.final_amount) - v_line.line_total), 2);

  UPDATE public.hub_receivables
  SET
    original_amount = v_new_orig,
    final_amount = v_new_final,
    net_amount_at_sale = v_new_net
  WHERE id = p_receivable_id
  RETURNING * INTO v_rec;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'removed_line_id', p_line_id,
    'removed_line', to_jsonb(v_line),
    'stock_restored', v_stock_restored,
    'receivable', to_jsonb(v_rec)
  );

  INSERT INTO public.hub_financial_idempotency_requests (
    clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, 'remove_line', p_idempotency_key, p_receivable_id, p_payload_hash, v_response, p_user_id
  );

  RETURN v_response;
END;
$$;

-- 5.4 Cancelamento 100% atômico e idempotente de recebível
CREATE OR REPLACE FUNCTION public.hub_cancel_receivable_atomic(
  p_clinic_id uuid,
  p_receivable_id uuid,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_reason text,
  p_intent text,
  p_user_id uuid DEFAULT NULL,
  p_confirm_stock_return boolean DEFAULT false,
  p_stock_return_condition text DEFAULT 'sellable',
  p_line_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.hub_financial_idempotency_requests%ROWTYPE;
  v_rec public.hub_receivables%ROWTYPE;
  v_cancel_rebill boolean;
  v_posted_count int;
  v_stock_res jsonb := '{}'::jsonb;
  v_stock_restored int := 0;
  v_stock_unsellable int := 0;
  v_stock_skipped int := 0;
  v_clinical_skipped int := 0;
  v_response jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR NULLIF(trim(COALESCE(p_payload_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key e payload_hash obrigatórios' USING ERRCODE = 'P0001';
  END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Motivo obrigatório (mín. 3 caracteres)' USING ERRCODE = 'P0001';
  END IF;
  IF p_intent NOT IN ('reissue_billing', 'void_sale') THEN
    RAISE EXCEPTION 'intent inválido (reissue_billing|void_sale)' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_idem:cancel_receivable:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_req
  FROM public.hub_financial_idempotency_requests
  WHERE clinic_id = p_clinic_id
    AND operation = 'cancel_receivable'
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_req.response || jsonb_build_object('replayed', true);
  END IF;

  -- Lock recebível -> payments
  SELECT * INTO v_rec
  FROM public.hub_receivables
  WHERE id = p_receivable_id AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recebível não encontrado' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM public.hub_payments
  WHERE receivable_id = p_receivable_id
  ORDER BY id ASC
  FOR UPDATE;

  IF v_rec.status = 'cancelled' THEN
    v_response := jsonb_build_object(
      'ok', true,
      'replayed', false,
      'already_cancelled', true,
      'receivable', to_jsonb(v_rec),
      'stock_restored', 0,
      'stock_unsellable', 0,
      'stock_skipped', 0,
      'clinical_skipped', 0
    );
    INSERT INTO public.hub_financial_idempotency_requests (
      clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
    ) VALUES (
      p_clinic_id, 'cancel_receivable', p_idempotency_key, p_receivable_id, p_payload_hash, v_response, p_user_id
    );
    RETURN v_response;
  END IF;

  IF v_rec.status = 'refunded' THEN
    RAISE EXCEPTION 'Recebível já reembolsado não pode ser cancelado.' USING ERRCODE = 'P0001';
  END IF;

  SELECT COUNT(*) INTO v_posted_count
  FROM public.hub_payments
  WHERE receivable_id = p_receivable_id AND status = 'posted';

  IF v_posted_count > 0 THEN
    RAISE EXCEPTION 'Estorne os pagamentos antes de cancelar o recebível' USING ERRCODE = 'P0001';
  END IF;

  -- Validação atômica de pacotes ANTES de qualquer escrita em estoque ou write_off
  IF EXISTS (
    SELECT 1
    FROM public.hub_customer_package_balances b
    JOIN public.hub_package_redemptions r
      ON r.balance_id = b.id AND r.reversed_at IS NULL
    WHERE b.purchased_receivable_id = p_receivable_id
      AND b.clinic_id = p_clinic_id
  ) THEN
    RAISE EXCEPTION 'PACKAGE_BALANCE_HAS_REDEMPTIONS: Não é possível cancelar: o pacote já teve sessões consumidas. Estorne os resgates antes.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Atualiza status dos saldos de pacote vinculados na mesma transação
  UPDATE public.hub_customer_package_balances
  SET status = 'voided'
  WHERE purchased_receivable_id = p_receivable_id
    AND clinic_id = p_clinic_id
    AND status IN ('pending', 'active');

  v_cancel_rebill := (p_intent = 'reissue_billing');

  INSERT INTO public.hub_financial_adjustments (
    clinic_id, receivable_id, adjustment_type, amount, reason, created_by_user_id
  ) VALUES (
    p_clinic_id, p_receivable_id, 'write_off', v_rec.final_amount, trim(p_reason), p_user_id
  );

  UPDATE public.hub_receivables
  SET status = 'cancelled', cancel_rebill = v_cancel_rebill
  WHERE id = p_receivable_id
  RETURNING * INTO v_rec;

  IF p_confirm_stock_return THEN
    v_stock_res := public.hub_confirm_receivable_product_return(
      p_clinic_id,
      p_receivable_id,
      COALESCE(p_stock_return_condition, 'sellable'),
      'Devolução física confirmada no cancelamento: ' || trim(p_reason),
      p_user_id,
      p_line_ids
    );
    v_stock_restored := COALESCE((v_stock_res->>'restored')::int, 0);
    v_stock_unsellable := COALESCE((v_stock_res->>'unsellable')::int, 0);
    v_stock_skipped := COALESCE((v_stock_res->>'skipped')::int, 0);
    v_clinical_skipped := COALESCE((v_stock_res->>'clinical_skipped')::int, 0);
  END IF;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'already_cancelled', false,
    'receivable', to_jsonb(v_rec),
    'stock_restored', v_stock_restored,
    'stock_unsellable', v_stock_unsellable,
    'stock_skipped', v_stock_skipped,
    'clinical_skipped', v_clinical_skipped
  );

  INSERT INTO public.hub_financial_idempotency_requests (
    clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, 'cancel_receivable', p_idempotency_key, p_receivable_id, p_payload_hash, v_response, p_user_id
  );

  RETURN v_response;
END;
$$;

-- 5.5 Atualização atômica de desconto em series_invoice (somente enquanto todos os recebíveis forem pending puros)
CREATE OR REPLACE FUNCTION public.hub_update_series_invoice_discount_atomic(
  p_clinic_id uuid,
  p_comanda_id uuid,
  p_discount_amount numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_comanda public.hub_comandas%ROWTYPE;
  v_subtotal numeric(14,2);
  v_discount numeric(14,2);
  v_total numeric(14,2);
  v_rec public.hub_receivables%ROWTYPE;
  v_rec_ids uuid[] := ARRAY[]::uuid[];
  v_sum_orig numeric(14,2) := 0;
  v_remaining_disc numeric(14,2);
  v_rec_disc numeric(14,2);
  v_idx int := 0;
  v_cnt int := 0;
BEGIN
  v_discount := round(GREATEST(0, COALESCE(p_discount_amount, 0)), 2);

  SELECT * INTO v_comanda
  FROM public.hub_comandas
  WHERE id = p_comanda_id AND clinic_id = p_clinic_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comanda não encontrada' USING ERRCODE = 'P0002';
  END IF;

  IF v_comanda.origin_type IS DISTINCT FROM 'series_invoice' THEN
    RAISE EXCEPTION 'Operação permitida apenas para fatura de série (series_invoice)' USING ERRCODE = 'P0001';
  END IF;

  SELECT round(COALESCE(SUM(line_total), 0), 2) INTO v_subtotal
  FROM public.hub_comanda_items
  WHERE comanda_id = p_comanda_id AND clinic_id = p_clinic_id;

  IF v_discount > v_subtotal + 0.009 THEN
    RAISE EXCEPTION 'Desconto excede o subtotal da comanda' USING ERRCODE = 'P0001';
  END IF;

  -- Lock recebíveis em ordem estável
  FOR v_rec IN
    SELECT * FROM public.hub_receivables
    WHERE comanda_id = p_comanda_id
      AND clinic_id = p_clinic_id
      AND deleted_at IS NULL
      AND status <> 'cancelled'
      AND parent_receivable_id IS NULL
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    IF NOT public.hub_is_pure_pending_receivable(v_rec.id) THEN
      RAISE EXCEPTION 'RECEIVABLE_NOT_PURE_PENDING: Não é possível alterar o desconto após pagamentos, devoluções ou ajustes na fatura da série.'
        USING ERRCODE = 'P0001';
    END IF;
    v_rec_ids := array_append(v_rec_ids, v_rec.id);
    v_sum_orig := round(v_sum_orig + v_rec.original_amount, 2);
  END LOOP;

  v_total := round(GREATEST(0, v_subtotal - v_discount), 2);

  UPDATE public.hub_comandas
  SET subtotal_amount = v_subtotal,
      discount_amount = v_discount,
      total_amount = v_total
  WHERE id = p_comanda_id;

  v_cnt := COALESCE(array_length(v_rec_ids, 1), 0);
  v_remaining_disc := v_discount;

  IF v_cnt > 0 AND v_sum_orig > 0 THEN
    FOR v_idx IN 1..v_cnt LOOP
      SELECT * INTO v_rec FROM public.hub_receivables WHERE id = v_rec_ids[v_idx];
      IF v_idx = v_cnt THEN
        v_rec_disc := round(LEAST(v_rec.original_amount, v_remaining_disc), 2);
      ELSE
        v_rec_disc := round(LEAST(v_rec.original_amount, v_remaining_disc, (v_discount * v_rec.original_amount) / v_sum_orig), 2);
      END IF;
      v_remaining_disc := round(GREATEST(0, v_remaining_disc - v_rec_disc), 2);

      -- Preserva original_amount bruto intacto; atualiza final_amount, net_amount_at_sale e header_discount_applied!
      UPDATE public.hub_receivables
      SET final_amount = round(GREATEST(0, v_rec.original_amount - v_rec_disc), 2),
          net_amount_at_sale = round(GREATEST(0, v_rec.original_amount - v_rec_disc), 2),
          header_discount_applied = v_rec_disc
      WHERE id = v_rec.id;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'subtotal_amount', v_subtotal,
    'discount_amount', v_discount,
    'total_amount', v_total,
    'updated_receivables', v_cnt
  );
END;
$$;

-- 5.6 Resolução 100% atômica e idempotente de cancelamento operacional da comanda
CREATE OR REPLACE FUNCTION public.hub_resolve_comanda_cancellation_atomic(
  p_clinic_id uuid,
  p_comanda_id uuid,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_resolution text,
  p_reason text,
  p_user_id uuid DEFAULT NULL,
  p_cash_session_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.hub_financial_idempotency_requests%ROWTYPE;
  v_comanda public.hub_comandas%ROWTYPE;
  v_rec public.hub_receivables%ROWTYPE;
  v_pay public.hub_payments%ROWTYPE;
  v_paid_effective numeric(14,2) := 0;
  v_total_reversed numeric(14,2) := 0;
  v_restored_credit numeric(14,2) := 0;
  v_credit_to_grant numeric(14,2) := 0;
  v_sess_status text;
  v_now timestamptz := now();
  v_fin_status text := 'balanced';
  v_response jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR NULLIF(trim(COALESCE(p_payload_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key e payload_hash obrigatórios' USING ERRCODE = 'P0001';
  END IF;
  IF p_resolution NOT IN ('refund', 'customer_credit', 'keep_billing') THEN
    RAISE EXCEPTION 'resolution inválida' USING ERRCODE = 'P0001';
  END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Motivo obrigatório (mín. 3 caracteres)' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_idem:resolve_comanda_cancellation:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_req
  FROM public.hub_financial_idempotency_requests
  WHERE clinic_id = p_clinic_id
    AND operation = 'resolve_comanda_cancellation'
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_req.response || jsonb_build_object('replayed', true);
  END IF;

  -- Ordem canônica: 1) hub_comandas -> 2) hub_guardians (se houver) -> 3) hub_receivables -> 4) hub_payments
  SELECT * INTO v_comanda
  FROM public.hub_comandas
  WHERE id = p_comanda_id AND clinic_id = p_clinic_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comanda não encontrada' USING ERRCODE = 'P0002';
  END IF;

  IF v_comanda.cancellation_pending_at IS NULL OR v_comanda.cancellation_resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'NO_CANCELLATION_PENDING: Esta comanda não possui pendência de cancelamento para resolver.'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_comanda.guardian_id IS NOT NULL THEN
    PERFORM 1 FROM public.hub_guardians
    WHERE id = v_comanda.guardian_id AND clinic_id = p_clinic_id
    FOR UPDATE;
  END IF;

  -- Lock recebíveis da comanda em ordem estável e soma pago líquido efetivo
  FOR v_rec IN
    SELECT * FROM public.hub_receivables
    WHERE comanda_id = p_comanda_id AND clinic_id = p_clinic_id AND deleted_at IS NULL
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    IF NOT (v_rec.status = 'cancelled' AND COALESCE(v_rec.returned_amount, 0) <= 0.009) THEN
      v_paid_effective := round(v_paid_effective + public.hub_net_paid_effective(v_rec.id), 2);
    END IF;
  END LOOP;

  IF p_resolution = 'refund' THEN
    IF v_paid_effective <= 0.009 THEN
      RAISE EXCEPTION 'Não há pagamentos na comanda para reembolsar.' USING ERRCODE = 'P0001';
    END IF;

    FOR v_pay IN
      SELECT p.*
      FROM public.hub_payments p
      JOIN public.hub_receivables r ON r.id = p.receivable_id
      WHERE r.comanda_id = p_comanda_id
        AND r.clinic_id = p_clinic_id
        AND p.status = 'posted'
      ORDER BY r.id ASC, p.id ASC
      FOR UPDATE OF p
    LOOP
      PERFORM public.hub_reverse_payment(
        v_pay.id, p_clinic_id, p_user_id, trim(p_reason), 'payment_reversal', NULL, NULL
      );
      v_total_reversed := round(v_total_reversed + v_pay.amount, 2);
    END LOOP;

  ELSIF p_resolution = 'customer_credit' THEN
    IF v_comanda.guardian_id IS NULL THEN
      RAISE EXCEPTION 'Comanda sem tutor — não é possível creditar saldo.' USING ERRCODE = 'P0001';
    END IF;
    IF v_paid_effective <= 0.009 THEN
      RAISE EXCEPTION 'Não há pagamentos na comanda para converter em crédito.' USING ERRCODE = 'P0001';
    END IF;

    IF p_cash_session_id IS NOT NULL THEN
      SELECT status INTO v_sess_status
      FROM public.hub_cash_sessions
      WHERE id = p_cash_session_id AND clinic_id = p_clinic_id;
      IF v_sess_status IS DISTINCT FROM 'open' THEN
        RAISE EXCEPTION 'Sessão de caixa inválida' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    FOR v_pay IN
      SELECT p.*
      FROM public.hub_payments p
      JOIN public.hub_receivables r ON r.id = p.receivable_id
      WHERE r.comanda_id = p_comanda_id
        AND r.clinic_id = p_clinic_id
        AND p.status = 'posted'
      ORDER BY r.id ASC, p.id ASC
      FOR UPDATE OF p
    LOOP
      PERFORM public.hub_reverse_payment(
        v_pay.id, p_clinic_id, p_user_id, trim(p_reason), 'payment_reversal', NULL, NULL
      );
      v_total_reversed := round(v_total_reversed + v_pay.amount, 2);
      IF v_pay.payment_method = 'customer_credit' THEN
        v_restored_credit := round(v_restored_credit + v_pay.amount, 2);
      END IF;
    END LOOP;

    -- Pagamentos já feitos com crédito voltam no hub_reverse_payment; credita apenas o restante efetivo (limitado a v_paid_effective - restored).
    v_credit_to_grant := round(GREATEST(0, LEAST(v_paid_effective, v_total_reversed) - v_restored_credit), 2);
    IF v_credit_to_grant > 0.009 THEN
      INSERT INTO public.hub_customer_credit_movements (
        clinic_id, guardian_id, direction, amount, reason,
        comanda_id, receivable_id, payment_method, cash_session_id, notes, created_by_user_id
      ) VALUES (
        p_clinic_id, v_comanda.guardian_id, 'in', v_credit_to_grant, trim(p_reason),
        p_comanda_id, NULL, NULL, p_cash_session_id,
        'Crédito por cancelamento operacional (comanda, atômico)', p_user_id
      );
    END IF;

  ELSE
    -- keep_billing
    IF v_paid_effective + 0.02 < v_comanda.total_amount AND v_comanda.total_amount > 0.009 THEN
      RAISE EXCEPTION 'Pagamento antecipado não cobre o total da comanda. Use reembolso ou crédito, ou ajuste a comanda antes de manter cobrança.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.hub_comandas
  SET
    cancellation_resolution = p_resolution,
    cancellation_resolution_reason = trim(p_reason),
    cancellation_resolved_at = v_now,
    cancellation_resolved_by_user_id = p_user_id,
    cancellation_pending_at = NULL,
    status = 'fechada',
    closed_at = v_now,
    financial_status = v_fin_status
  WHERE id = p_comanda_id
  RETURNING * INTO v_comanda;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'comanda', to_jsonb(v_comanda),
    'total_reversed', v_total_reversed,
    'restored_customer_credit', v_restored_credit,
    'credit_granted', v_credit_to_grant
  );

  INSERT INTO public.hub_financial_idempotency_requests (
    clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, 'resolve_comanda_cancellation', p_idempotency_key, p_comanda_id, p_payload_hash, v_response, p_user_id
  );

  RETURN v_response;
END;
$$;

-- 5.7 Estorno atômico e idempotente de aplicação clínica (vacina / vermífugo)
--     Diferencia explicitamente:
--       'entry_error' -> erro de lançamento (nunca aplicado) => pode devolver ao estoque vendável (1x)
--       'applied'     -> produto efetivamente aplicado no pet => NÃO devolve ao estoque vendável
--       'unsellable'  -> produto inutilizado/descartado       => NÃO devolve ao estoque vendável
CREATE OR REPLACE FUNCTION public.hub_reverse_preventive_record_atomic(
  p_clinic_id uuid,
  p_kind text,
  p_record_id uuid,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_stock_disposition text DEFAULT 'applied',
  p_reason text DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.hub_financial_idempotency_requests%ROWTYPE;
  v_comanda_id uuid;
  v_deleted_at timestamptz;
  v_stock_mov_id uuid;
  v_item_id uuid;
  v_lot_id uuid;
  v_qty numeric(14,4) := 1;
  v_unit_cost numeric(12,2);
  v_name text;
  v_pet_id uuid;
  v_case_id uuid;
  v_encounter_id uuid;
  v_ref_type text;
  v_label text;
  v_already_reversed boolean := false;
  v_stock_restored boolean := false;
  v_response jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR NULLIF(trim(COALESCE(p_payload_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key e payload_hash obrigatórios' USING ERRCODE = 'P0001';
  END IF;
  IF p_kind NOT IN ('vaccination', 'deworming') THEN
    RAISE EXCEPTION 'kind inválido (vaccination|deworming)' USING ERRCODE = 'P0001';
  END IF;
  IF p_stock_disposition NOT IN ('entry_error', 'applied', 'unsellable') THEN
    RAISE EXCEPTION 'stock_disposition inválida (entry_error|applied|unsellable)' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_idem:reverse_preventive:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_req
  FROM public.hub_financial_idempotency_requests
  WHERE clinic_id = p_clinic_id
    AND operation = 'reverse_preventive'
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_req.response || jsonb_build_object('replayed', true);
  END IF;

  -- Trava comanda vinculada primeiro (ordem canônica; serializa contra hub_checkout_comanda_bill).
  FOR v_comanda_id IN
    SELECT DISTINCT ci.comanda_id
    FROM public.hub_comanda_items ci
    WHERE ci.clinic_id = p_clinic_id
      AND ci.origin_type = p_kind
      AND ci.origin_id = p_record_id
    ORDER BY ci.comanda_id ASC
  LOOP
    PERFORM 1 FROM public.hub_comandas
    WHERE id = v_comanda_id AND clinic_id = p_clinic_id
    FOR UPDATE;
  END LOOP;

  IF p_kind = 'vaccination' THEN
    v_ref_type := 'hub_vaccination_reversed';
    v_label := 'Vacina';
    SELECT deleted_at, stock_movement_id, hub_inventory_item_id, hub_inventory_lot_id,
           vaccine_name, pet_id, hub_case_id, hub_encounter_id
    INTO v_deleted_at, v_stock_mov_id, v_item_id, v_lot_id, v_name, v_pet_id, v_case_id, v_encounter_id
    FROM public.hub_vaccination_records
    WHERE id = p_record_id AND clinic_id = p_clinic_id
    FOR UPDATE;
  ELSE
    v_ref_type := 'hub_deworming_reversed';
    v_label := 'Vermífugo';
    SELECT deleted_at, stock_movement_id, hub_inventory_item_id, hub_inventory_lot_id,
           product_name, pet_id, hub_case_id, hub_encounter_id
    INTO v_deleted_at, v_stock_mov_id, v_item_id, v_lot_id, v_name, v_pet_id, v_case_id, v_encounter_id
    FROM public.hub_deworming_records
    WHERE id = p_record_id AND clinic_id = p_clinic_id
    FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PREVENTIVE_NOT_FOUND: % não encontrada', v_label USING ERRCODE = 'P0002';
  END IF;

  v_already_reversed := (v_deleted_at IS NOT NULL);

  -- Bloqueia apenas se existir cobertura ATIVA em recebível (covers_comanda_item = true).
  -- Após cancelamento com reissue_billing (covers_comanda_item = false), permite estornar.
  IF NOT v_already_reversed AND EXISTS (
    SELECT 1
    FROM public.hub_comanda_items ci
    JOIN public.hub_receivable_lines rl
      ON rl.comanda_item_id = ci.id
     AND rl.clinic_id = p_clinic_id
     AND rl.covers_comanda_item = true
    JOIN public.hub_receivables r
      ON r.id = rl.receivable_id
     AND r.clinic_id = p_clinic_id
     AND r.status <> 'cancelled'
    WHERE ci.clinic_id = p_clinic_id
      AND ci.origin_type = p_kind
      AND ci.origin_id = p_record_id
  ) THEN
    RAISE EXCEPTION 'PREVENTIVE_BILLED: A cobrança desta aplicação já foi faturada. Estorne ou cancele a cobrança no Financeiro antes de estornar a aplicação.'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_already_reversed THEN
    IF p_kind = 'vaccination' THEN
      UPDATE public.hub_vaccination_records
      SET deleted_at = now()
      WHERE id = p_record_id AND clinic_id = p_clinic_id AND deleted_at IS NULL;
    ELSE
      UPDATE public.hub_deworming_records
      SET deleted_at = now()
      WHERE id = p_record_id AND clinic_id = p_clinic_id AND deleted_at IS NULL;
    END IF;
  END IF;

  -- Reentrada ao estoque vendável SOMENTE em erro de lançamento (dose nunca aplicada) e sem restock prévio.
  IF p_stock_disposition = 'entry_error' AND v_stock_mov_id IS NOT NULL THEN
    SELECT item_id, lot_id, COALESCE(qty, 1), unit_cost
    INTO v_item_id, v_lot_id, v_qty, v_unit_cost
    FROM public.hub_stock_movements
    WHERE id = v_stock_mov_id AND clinic_id = p_clinic_id;

    IF v_item_id IS NOT NULL AND v_lot_id IS NOT NULL THEN
      PERFORM 1 FROM public.hub_inventory_lots
      WHERE id = v_lot_id AND clinic_id = p_clinic_id
      FOR UPDATE;

      IF NOT EXISTS (
        SELECT 1
        FROM public.hub_stock_movements sm
        WHERE sm.clinic_id = p_clinic_id
          AND sm.movement_type = 'adjustment_in'
          AND (
            (sm.reference_type = v_ref_type AND sm.reference_id = p_record_id)
            OR (
              sm.reference_type = 'hub_receivable_product_restock'
              AND sm.reference_id IN (
                SELECT rl.id
                FROM public.hub_comanda_items ci
                JOIN public.hub_receivable_lines rl ON rl.comanda_item_id = ci.id
                WHERE ci.clinic_id = p_clinic_id
                  AND ci.origin_type = p_kind
                  AND ci.origin_id = p_record_id
              )
            )
          )
      ) THEN
        INSERT INTO public.hub_stock_movements (
          clinic_id, item_id, lot_id, movement_type, qty, unit_cost, notes,
          reference_type, reference_id, created_by
        ) VALUES (
          p_clinic_id, v_item_id, v_lot_id, 'adjustment_in', GREATEST(v_qty, 1), v_unit_cost,
          'Estorno por erro de lançamento (' || lower(v_label) || '): ' || COALESCE(v_name, '') ||
            CASE WHEN NULLIF(trim(COALESCE(p_reason, '')), '') IS NOT NULL THEN ' — ' || trim(p_reason) ELSE '' END,
          v_ref_type, p_record_id, p_actor_user_id
        );
        v_stock_restored := true;
      END IF;
    END IF;
  END IF;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'already_reversed', v_already_reversed,
    'stock_disposition', p_stock_disposition,
    'stock_restored', v_stock_restored,
    'pet_id', v_pet_id,
    'hub_case_id', v_case_id,
    'hub_encounter_id', v_encounter_id,
    'item_name', v_name
  );

  INSERT INTO public.hub_financial_idempotency_requests (
    clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, 'reverse_preventive', p_idempotency_key, p_record_id, p_payload_hash, v_response, p_actor_user_id
  );

  RETURN v_response;
END;
$$;

-- ============================================================================
-- 6. Permissões de execução das RPCs: EXCLUSIVAMENTE service_role
-- ============================================================================

REVOKE ALL ON FUNCTION public.hub_is_pure_pending_receivable(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_is_pure_pending_receivable(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.hub_is_clinical_consumption_line(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_is_clinical_consumption_line(uuid, uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.hub_post_payment(
  uuid, uuid, numeric, text, uuid, uuid, integer, timestamptz, timestamptz, text,
  uuid, numeric, numeric, text, text, text, uuid, numeric, numeric, numeric
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_post_payment(
  uuid, uuid, numeric, text, uuid, uuid, integer, timestamptz, timestamptz, text,
  uuid, numeric, numeric, text, text, text, uuid, numeric, numeric, numeric
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_reverse_payment(
  uuid, uuid, uuid, text, text, text, date
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_reverse_payment(
  uuid, uuid, uuid, text, text, text, date
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_return_receivable_product_lines(
  uuid, uuid, uuid, text, text, uuid[], text, date, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_return_receivable_product_lines(
  uuid, uuid, uuid, text, text, uuid[], text, date, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_confirm_receivable_product_return(
  uuid, uuid, text, text, uuid, uuid[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_confirm_receivable_product_return(
  uuid, uuid, text, text, uuid, uuid[]
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_checkout_comanda_bill(
  uuid, uuid, uuid, jsonb, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_checkout_comanda_bill(
  uuid, uuid, uuid, jsonb, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_add_receivable_line_atomic(
  uuid, uuid, uuid, text, text, text, numeric, numeric, numeric, uuid, uuid, uuid, uuid, text, uuid, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_add_receivable_line_atomic(
  uuid, uuid, uuid, text, text, text, numeric, numeric, numeric, uuid, uuid, uuid, uuid, text, uuid, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_create_complementary_receivable_atomic(
  uuid, uuid, uuid, text, text, text, numeric, numeric, numeric, uuid, uuid, uuid, uuid, text, uuid, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_create_complementary_receivable_atomic(
  uuid, uuid, uuid, text, text, text, numeric, numeric, numeric, uuid, uuid, uuid, uuid, text, uuid, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_remove_receivable_line_atomic(
  uuid, uuid, uuid, uuid, text, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_remove_receivable_line_atomic(
  uuid, uuid, uuid, uuid, text, text, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_cancel_receivable_atomic(
  uuid, uuid, uuid, text, text, text, uuid, boolean, text, uuid[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_cancel_receivable_atomic(
  uuid, uuid, uuid, text, text, text, uuid, boolean, text, uuid[]
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_update_series_invoice_discount_atomic(
  uuid, uuid, numeric
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_update_series_invoice_discount_atomic(
  uuid, uuid, numeric
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_resolve_comanda_cancellation_atomic(
  uuid, uuid, uuid, text, text, text, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_resolve_comanda_cancellation_atomic(
  uuid, uuid, uuid, text, text, text, uuid, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_reverse_preventive_record_atomic(
  uuid, text, uuid, uuid, text, text, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_reverse_preventive_record_atomic(
  uuid, text, uuid, uuid, text, text, text, uuid
) TO service_role;

NOTIFY pgrst, 'reload schema';
