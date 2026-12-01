-- PetMi Hub — P2-06: faturamento de comanda atômico (recebível + linhas + sale_out).
-- Pré-requisitos: 008 (hub_stock_movements), 035/041/042/171/182 (receivables/lines),
--   161 (padrão RPC), 162 (uniq_hub_stock_movements_clinic_type_ref).
-- A aplicação Node exige esta RPC em preprod/produção; fallback TS só em test / HUB_CHECKOUT_BILL_TS_FALLBACK=1.

CREATE OR REPLACE FUNCTION public.hub_checkout_comanda_bill(
  p_clinic_id uuid,
  p_comanda_id uuid,
  p_created_by_user_id uuid DEFAULT NULL,
  p_groups jsonb DEFAULT '[]'::jsonb,
  p_stock_outs jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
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
  v_today date := (timezone('America/Sao_Paulo', now()))::date;
BEGIN
  IF p_groups IS NULL OR jsonb_typeof(p_groups) <> 'array' OR jsonb_array_length(p_groups) = 0 THEN
    RAISE EXCEPTION 'Nenhum grupo de faturamento informado' USING ERRCODE = 'P0001';
  END IF;

  IF p_stock_outs IS NULL OR jsonb_typeof(p_stock_outs) <> 'array' THEN
    p_stock_outs := '[]'::jsonb;
  END IF;

  -- Trava lotes em ordem estável (anti-deadlock + anti-corrida da última unidade).
  FOR v_lot_id IN
    SELECT DISTINCT (elem->>'lot_id')::uuid AS lot_id
    FROM jsonb_array_elements(p_stock_outs) elem
    WHERE elem->>'lot_id' IS NOT NULL
    ORDER BY 1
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

  -- Recebíveis + linhas
  FOR v_group IN SELECT value FROM jsonb_array_elements(p_groups)
  LOOP
    INSERT INTO public.hub_receivables (
      clinic_id,
      unit_id,
      guardian_id,
      source_type,
      source_id,
      comanda_id,
      original_amount,
      final_amount,
      net_amount_at_sale,
      returned_amount,
      status,
      due_date,
      notes
    ) VALUES (
      p_clinic_id,
      NULLIF(v_group->>'unit_id', '')::uuid,
      NULLIF(v_group->>'guardian_id', '')::uuid,
      'manual',
      (v_group->>'source_id')::uuid,
      p_comanda_id,
      round(COALESCE((v_group->>'original_amount')::numeric, 0), 2),
      round(COALESCE((v_group->>'final_amount')::numeric, 0), 2),
      round(COALESCE((v_group->>'final_amount')::numeric, 0), 2),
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
          clinic_id,
          receivable_id,
          comanda_id,
          comanda_item_id,
          pet_id,
          line_kind,
          source_line_id,
          hub_service_type_id,
          hub_inventory_item_id,
          hub_inventory_lot_id,
          description,
          quantity,
          unit_sale_amount,
          unit_cost_amount,
          line_total,
          sort_order,
          commission_staff_member_id,
          commission_staff_source,
          commission_attributed_at,
          commission_rule_id,
          commission_rule_basis,
          commission_rule_rate,
          commission_basis_amount,
          commission_original_amount,
          commission_accrued_at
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

  -- Baixas de estoque (na mesma transação; saldo já enxerga inserts anteriores do loop)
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
    WHERE id = v_lot_id
      AND clinic_id = p_clinic_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Lote inválido para esta clínica.' USING ERRCODE = 'P0001';
    END IF;

    IF v_lot.item_id IS DISTINCT FROM v_item_id THEN
      RAISE EXCEPTION 'Lote não pertence ao item de estoque selecionado.' USING ERRCODE = 'P0001';
    END IF;

    IF v_lot.expiry_date IS NOT NULL AND v_lot.expiry_date < v_today THEN
      RAISE EXCEPTION 'Não é permitido usar lote vencido.' USING ERRCODE = 'P0001';
    END IF;

    -- Já baixado (idempotência por referência)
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
    WHERE clinic_id = p_clinic_id
      AND lot_id = v_lot_id;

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
          SELECT id INTO v_mov_id
          FROM public.hub_stock_movements
          WHERE clinic_id = p_clinic_id
            AND movement_type = 'sale_out'
            AND reference_type = v_ref_type
            AND reference_id = v_ref_id
          LIMIT 1;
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

COMMENT ON FUNCTION public.hub_checkout_comanda_bill IS
  'P2-06: cria recebíveis + linhas + sale_out na mesma transação; FOR UPDATE nos lotes (anti-corrida).';

REVOKE ALL ON FUNCTION public.hub_checkout_comanda_bill(uuid, uuid, uuid, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_checkout_comanda_bill(uuid, uuid, uuid, jsonb, jsonb)
  TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
