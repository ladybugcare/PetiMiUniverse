-- PetMi Hub — Data comercial da venda (retroativa) com auditoria.
-- Pré-requisitos: 039 hub_comandas, 138 competence_date, 136 posting_kind, 194 checkout bill, 205 settle.
-- Não reescreve created_at/opened_at. Caixa fechado permanece imutável.

ALTER TABLE public.hub_comandas
  ADD COLUMN IF NOT EXISTS sale_date date,
  ADD COLUMN IF NOT EXISTS sale_date_reason text,
  ADD COLUMN IF NOT EXISTS sale_date_set_by uuid,
  ADD COLUMN IF NOT EXISTS sale_date_set_at timestamptz;

COMMENT ON COLUMN public.hub_comandas.sale_date IS
  'Data comercial escolhida no lançamento. NULL = venda do dia do opened_at. Não substitui opened_at.';

CREATE INDEX IF NOT EXISTS idx_hub_comandas_clinic_sale_date
  ON public.hub_comandas (clinic_id, sale_date)
  WHERE sale_date IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.hub_comanda_sale_date_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  comanda_id uuid NOT NULL REFERENCES public.hub_comandas(id),
  previous_sale_date date,
  sale_date date,
  reason text NOT NULL,
  actor_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hub_comanda_sale_date_events_comanda
  ON public.hub_comanda_sale_date_events (comanda_id, created_at ASC);

COMMENT ON TABLE public.hub_comanda_sale_date_events IS
  'Auditoria append-only da data da venda. Correção posterior não apaga o registro anterior.';

ALTER TABLE public.hub_comanda_sale_date_events ENABLE ROW LEVEL SECURITY;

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
  v_sale_date date;
BEGIN
  IF p_groups IS NULL OR jsonb_typeof(p_groups) <> 'array' OR jsonb_array_length(p_groups) = 0 THEN
    RAISE EXCEPTION 'Nenhum grupo de faturamento informado' USING ERRCODE = 'P0001';
  END IF;

  IF p_stock_outs IS NULL OR jsonb_typeof(p_stock_outs) <> 'array' THEN
    p_stock_outs := '[]'::jsonb;
  END IF;

  -- Ordem canônica: trava comanda primeiro (serializa contra desconto/estorno preventivo/cancelamento).
  SELECT sale_date INTO v_sale_date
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
      returned_amount, status, due_date, notes, competence_date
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
      NULL,
      v_sale_date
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

CREATE OR REPLACE FUNCTION public.hub_settle_comanda(
  p_clinic_id uuid,
  p_comanda_id uuid,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_preview_token text,
  p_mode text,
  p_created_by_user_id uuid DEFAULT NULL,
  p_groups jsonb DEFAULT '[]'::jsonb,
  p_stock_outs jsonb DEFAULT '[]'::jsonb,
  p_allocations jsonb DEFAULT '[]'::jsonb,
  p_due_date date DEFAULT NULL,
  p_finance_handoff boolean DEFAULT false,
  p_supersede_intent_ids uuid[] DEFAULT ARRAY[]::uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.hub_financial_idempotency_requests%ROWTYPE;
  v_comanda public.hub_comandas%ROWTYPE;
  v_actual_hash text;
  v_checkout_result jsonb;
  v_receivable_ids uuid[] := ARRAY[]::uuid[];
  v_new_group_rec_ids uuid[] := ARRAY[]::uuid[];
  v_payment_ids uuid[] := ARRAY[]::uuid[];
  v_alloc_result jsonb := '[]'::jsonb;
  v_alloc jsonb;
  v_alloc_rec_id uuid;
  v_alloc_amount numeric(14, 2);
  v_alloc_method text;
  v_alloc_cash_session uuid;
  v_alloc_installments integer;
  v_alloc_idem uuid;
  v_alloc_pay_txn uuid;
  v_alloc_tendered numeric(14, 2);
  v_alloc_change numeric(14, 2);
  v_alloc_notes text;
  v_alloc_fee_rate numeric;
  v_alloc_fee_amount numeric;
  v_alloc_net numeric;
  v_alloc_group_index integer;
  v_alloc_pay_date timestamptz;
  v_alloc_eff_date timestamptz;
  v_alloc_posting text;
  v_alloc_corr text;
  v_alloc_corr_by uuid;
  v_post_result jsonb;
  v_payment_id uuid;
  v_response jsonb;
  v_bal RECORD;
  v_item RECORD;
  v_billed_item_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  IF p_idempotency_key IS NULL
     OR NULLIF(trim(COALESCE(p_payload_hash, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p_preview_token, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key, payload_hash e preview_token obrigatórios' USING ERRCODE = 'P0001';
  END IF;
  IF p_mode NOT IN ('receive', 'bill_only') THEN
    RAISE EXCEPTION 'mode inválido (esperado receive|bill_only)' USING ERRCODE = 'P0001';
  END IF;
  IF p_groups IS NULL OR jsonb_typeof(p_groups) <> 'array' THEN
    p_groups := '[]'::jsonb;
  END IF;
  IF p_stock_outs IS NULL OR jsonb_typeof(p_stock_outs) <> 'array' THEN
    p_stock_outs := '[]'::jsonb;
  END IF;
  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' THEN
    p_allocations := '[]'::jsonb;
  END IF;

  -- (1) Advisory lock por chave de idempotência
  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_idem:settle_comanda:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  -- (2) Idempotência: payload bateu? devolve o response salvo
  SELECT * INTO v_req
  FROM public.hub_financial_idempotency_requests
  WHERE clinic_id = p_clinic_id
    AND operation = 'settle_comanda'
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_req.response || jsonb_build_object('replayed', true);
  END IF;

  -- (3) Lock comanda; status obrigatório = aberta
  SELECT * INTO v_comanda
  FROM public.hub_comandas
  WHERE id = p_comanda_id
    AND clinic_id = p_clinic_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comanda não encontrada' USING ERRCODE = 'P0002';
  END IF;

  IF v_comanda.status IS DISTINCT FROM 'aberta' THEN
    RAISE EXCEPTION 'COMANDA_NOT_OPEN: Comanda não está aberta (status atual: %)', v_comanda.status
      USING ERRCODE = 'P0001';
  END IF;

  -- (4) Lock itens em ordem estável
  PERFORM 1
  FROM public.hub_comanda_items
  WHERE clinic_id = p_clinic_id
    AND comanda_id = p_comanda_id
  ORDER BY id ASC
  FOR UPDATE;

  -- (5) Lock recebíveis em ordem estável
  PERFORM 1
  FROM public.hub_receivables
  WHERE clinic_id = p_clinic_id
    AND comanda_id = p_comanda_id
    AND deleted_at IS NULL
  ORDER BY id ASC
  FOR UPDATE;

  -- (6) Confere hash de estado (preview_token enviado deve bater com o estado atual)
  v_actual_hash := public.hub_comanda_settlement_state_hash(p_clinic_id, p_comanda_id);
  IF v_actual_hash IS DISTINCT FROM p_preview_token THEN
    RAISE EXCEPTION 'BALANCE_CHANGED: Estado da comanda mudou desde o preview (hash atual: %, esperado: %).',
      v_actual_hash, p_preview_token
      USING ERRCODE = 'P0001';
  END IF;

  -- (7) Faturamento: se houver grupos, delega ao hub_checkout_comanda_bill
  IF jsonb_array_length(p_groups) > 0 THEN
    v_checkout_result := public.hub_checkout_comanda_bill(
      p_clinic_id := p_clinic_id,
      p_comanda_id := p_comanda_id,
      p_created_by_user_id := p_created_by_user_id,
      p_groups := p_groups,
      p_stock_outs := p_stock_outs
    );

    IF (v_checkout_result->>'ok')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Falha no checkout: %', v_checkout_result USING ERRCODE = 'P0001';
    END IF;

    SELECT ARRAY(
      SELECT (elem#>>'{}')::uuid
      FROM jsonb_array_elements(v_checkout_result->'receivable_ids') elem
    )
    INTO v_new_group_rec_ids;

    v_receivable_ids := v_new_group_rec_ids;

    -- Coleta comanda_item_ids que foram cobertos nesta fatia (para redenção de pacote adiante)
    SELECT COALESCE(array_agg(DISTINCT (ln->>'comanda_item_id')::uuid), ARRAY[]::uuid[])
    INTO v_billed_item_ids
    FROM jsonb_array_elements(p_groups) grp,
         jsonb_array_elements(grp->'lines') ln
    WHERE NULLIF(ln->>'comanda_item_id', '') IS NOT NULL;
  END IF;

  -- (8) Alocações / pagamentos: posta cada uma via hub_post_payment
  FOR v_alloc IN SELECT value FROM jsonb_array_elements(p_allocations)
  LOOP
    -- Resolve receivable_id: explícito OU via new_group_index
    v_alloc_rec_id := NULLIF(v_alloc->>'receivable_id', '')::uuid;
    v_alloc_group_index := NULLIF(v_alloc->>'new_group_index', '')::int;

    IF v_alloc_rec_id IS NULL AND v_alloc_group_index IS NOT NULL THEN
      IF v_alloc_group_index < 0
         OR v_alloc_group_index >= COALESCE(array_length(v_new_group_rec_ids, 1), 0) THEN
        RAISE EXCEPTION 'new_group_index inválido: %', v_alloc_group_index USING ERRCODE = 'P0001';
      END IF;
      v_alloc_rec_id := v_new_group_rec_ids[v_alloc_group_index + 1];
    END IF;

    IF v_alloc_rec_id IS NULL THEN
      RAISE EXCEPTION 'Alocação sem receivable_id nem new_group_index válido' USING ERRCODE = 'P0001';
    END IF;

    v_alloc_amount := round((v_alloc->>'amount')::numeric, 2);
    v_alloc_method := COALESCE(NULLIF(trim(v_alloc->>'payment_method'), ''), 'cash');
    v_alloc_cash_session := NULLIF(v_alloc->>'cash_session_id', '')::uuid;
    v_alloc_installments := GREATEST(1, COALESCE(NULLIF(v_alloc->>'installments', '')::int, 1));
    v_alloc_idem := NULLIF(v_alloc->>'idempotency_key', '')::uuid;
    v_alloc_pay_txn := NULLIF(v_alloc->>'payment_transaction_id', '')::uuid;
    v_alloc_tendered := NULLIF(v_alloc->>'tendered_amount', '')::numeric;
    v_alloc_change := NULLIF(v_alloc->>'change_amount', '')::numeric;
    v_alloc_notes := NULLIF(v_alloc->>'notes', '');
    v_alloc_fee_rate := NULLIF(v_alloc->>'card_fee_rate_percent', '')::numeric;
    v_alloc_fee_amount := NULLIF(v_alloc->>'card_fee_amount', '')::numeric;
    v_alloc_net := NULLIF(v_alloc->>'net_amount', '')::numeric;
    v_alloc_pay_date := COALESCE(NULLIF(v_alloc->>'payment_date', '')::timestamptz, now());
    v_alloc_eff_date := NULLIF(v_alloc->>'effective_payment_date', '')::timestamptz;
    v_alloc_posting := COALESCE(NULLIF(v_alloc->>'posting_kind', ''), 'operational');
    v_alloc_corr := NULLIF(v_alloc->>'correction_reason', '');
    v_alloc_corr_by := NULLIF(v_alloc->>'corrected_by_user_id', '')::uuid;

    IF v_alloc_idem IS NULL THEN
      RAISE EXCEPTION 'Alocação sem idempotency_key' USING ERRCODE = 'P0001';
    END IF;
    IF v_alloc_amount IS NULL OR v_alloc_amount <= 0 THEN
      RAISE EXCEPTION 'Alocação com amount inválido' USING ERRCODE = 'P0001';
    END IF;

    v_post_result := public.hub_post_payment(
      p_clinic_id := p_clinic_id,
      p_receivable_id := v_alloc_rec_id,
      p_amount := v_alloc_amount,
      p_payment_method := v_alloc_method,
      p_created_by_user_id := p_created_by_user_id,
      p_cash_session_id := v_alloc_cash_session,
      p_installments := v_alloc_installments,
      p_payment_date := v_alloc_pay_date,
      p_effective_payment_date := COALESCE(v_alloc_eff_date, v_alloc_pay_date),
      p_notes := v_alloc_notes,
      p_idempotency_key := v_alloc_idem,
      p_tendered_amount := v_alloc_tendered,
      p_change_amount := v_alloc_change,
      p_posting_kind := v_alloc_posting,
      p_payment_timing := 'on_checkout',
      p_correction_reason := v_alloc_corr,
      p_corrected_by_user_id := v_alloc_corr_by,
      p_card_fee_rate_percent := v_alloc_fee_rate,
      p_card_fee_amount := v_alloc_fee_amount,
      p_net_amount := v_alloc_net
    );

    IF (v_post_result->>'ok')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Falha ao postar pagamento: %', v_post_result USING ERRCODE = 'P0001';
    END IF;

    v_payment_id := ((v_post_result->'payment')->>'id')::uuid;
    v_payment_ids := array_append(v_payment_ids, v_payment_id);

    -- Grava settlement_id (sempre) + payment_transaction_id (quando informado)
    UPDATE public.hub_payments
    SET
      settlement_id = p_idempotency_key,
      payment_transaction_id = COALESCE(payment_transaction_id, v_alloc_pay_txn)
    WHERE id = v_payment_id
      AND clinic_id = p_clinic_id;

    v_alloc_result := v_alloc_result || jsonb_build_array(jsonb_build_object(
      'payment_id', v_payment_id,
      'payment_transaction_id', v_alloc_pay_txn,
      'receivable_id', v_alloc_rec_id,
      'amount', v_alloc_amount
    ));
  END LOOP;

  -- (9) finance_handoff: marca prazo fiscal para o Caixa
  IF p_finance_handoff THEN
    UPDATE public.hub_comandas
    SET finance_handoff_at = COALESCE(finance_handoff_at, now())
    WHERE id = p_comanda_id
      AND clinic_id = p_clinic_id;
  END IF;

  -- (10) Supersede intents em aberto (ex.: Petmi Recebe superado por pagamento manual)
  IF p_supersede_intent_ids IS NOT NULL AND array_length(p_supersede_intent_ids, 1) > 0 THEN
    UPDATE public.hub_payment_intents
    SET status = 'superseded',
        updated_at = now()
    WHERE id = ANY (p_supersede_intent_ids)
      AND clinic_id = p_clinic_id
      AND status IN ('open', 'creating', 'creation_unknown');
  END IF;

  -- (11) Redenção de pacotes para itens cobertos
  --     Regra: para cada comanda_item com package_balance_id, se o item foi faturado
  --     neste settle (grupos) OU já tem cobertura via receivable_line ativa, debita 1 sessão
  --     do saldo (idempotente por hub_package_redemptions.comanda_item_id).
  FOR v_item IN
    SELECT ci.id AS comanda_item_id,
           ci.package_balance_id,
           ci.pet_id
    FROM public.hub_comanda_items ci
    WHERE ci.clinic_id = p_clinic_id
      AND ci.comanda_id = p_comanda_id
      AND ci.package_balance_id IS NOT NULL
      AND (
        ci.id = ANY (v_billed_item_ids)
        OR EXISTS (
          SELECT 1
          FROM public.hub_receivable_lines rl
          JOIN public.hub_receivables r
            ON r.id = rl.receivable_id
           AND r.clinic_id = p_clinic_id
          WHERE rl.clinic_id = p_clinic_id
            AND rl.comanda_item_id = ci.id
            AND rl.covers_comanda_item = true
            AND r.status <> 'cancelled'
        )
      )
    ORDER BY ci.id ASC
  LOOP
    -- Pula se já existe redenção ativa para este comanda_item
    IF EXISTS (
      SELECT 1 FROM public.hub_package_redemptions pr
      WHERE pr.comanda_item_id = v_item.comanda_item_id
        AND pr.reversed_at IS NULL
    ) THEN
      CONTINUE;
    END IF;

    -- Lock no saldo de pacote
    SELECT id, sessions_remaining, status
    INTO v_bal
    FROM public.hub_customer_package_balances
    WHERE id = v_item.package_balance_id
      AND clinic_id = p_clinic_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PACKAGE_BALANCE_NOT_FOUND: Saldo de pacote % não encontrado', v_item.package_balance_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_bal.status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'PACKAGE_BALANCE_NOT_ACTIVE: Saldo de pacote % não está ativo (status: %)',
        v_item.package_balance_id, v_bal.status
        USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.hub_customer_package_balances
    SET sessions_remaining = sessions_remaining - 1
    WHERE id = v_bal.id
      AND status = 'active'
      AND sessions_remaining > 0;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PACKAGE_BALANCE_EXHAUSTED: Saldo de pacote % esgotado', v_item.package_balance_id
        USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.hub_package_redemptions (
      clinic_id, balance_id, comanda_item_id, redeemed_at, redeemed_by_staff_id
    ) VALUES (
      p_clinic_id, v_bal.id, v_item.comanda_item_id, now(), NULL
    );
  END LOOP;

  -- (12) Marca efeitos pendentes pós-settle (fechamento, notificações, ...)
  UPDATE public.hub_comandas
  SET settlement_effects_pending_at = now()
  WHERE id = p_comanda_id
    AND clinic_id = p_clinic_id;

  -- Atualiza lista final de receivable_ids (soma os criados agora com os já existentes da comanda)
  SELECT COALESCE(array_agg(r.id ORDER BY r.id), ARRAY[]::uuid[])
  INTO v_receivable_ids
  FROM public.hub_receivables r
  WHERE r.clinic_id = p_clinic_id
    AND r.comanda_id = p_comanda_id
    AND r.deleted_at IS NULL;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'settlement_id', p_idempotency_key,
    'mode', p_mode,
    'receivable_ids', to_jsonb(v_receivable_ids),
    'payment_ids', to_jsonb(v_payment_ids),
    'allocations', v_alloc_result,
    'finance_handoff', p_finance_handoff,
    'due_date', p_due_date
  );

  INSERT INTO public.hub_financial_idempotency_requests (
    clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, 'settle_comanda', p_idempotency_key, p_comanda_id, p_payload_hash, v_response, p_created_by_user_id
  );

  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.hub_checkout_comanda_bill(uuid, uuid, uuid, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_checkout_comanda_bill(uuid, uuid, uuid, jsonb, jsonb)
  TO service_role;

REVOKE ALL ON FUNCTION public.hub_settle_comanda(
  uuid, uuid, uuid, text, text, text, uuid, jsonb, jsonb, jsonb, date, boolean, uuid[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_settle_comanda(
  uuid, uuid, uuid, text, text, text, uuid, jsonb, jsonb, jsonb, date, boolean, uuid[]
) TO service_role;

NOTIFY pgrst, 'reload schema';
