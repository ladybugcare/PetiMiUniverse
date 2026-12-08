-- PetMi Hub — Settle atômico da comanda (G-04).
-- Pré-requisitos: 035, 039, 039a, 044, 045, 076, 077, 078, 143, 145, 174, 182, 186, 194, 199, 203, 204.
--
-- Esta migration entrega o fluxo transacional de "fechar a comanda": faturamento
-- (checkout), postagem de pagamentos agrupados em uma transação, redenção de
-- pacotes e marcação de handoff financeiro, tudo sob uma única chave de
-- idempotência (settlement_id) e protegido por state hash da comanda.
--
-- Ordem canônica de locks (anti-deadlock):
--   1. pg_advisory_xact_lock (chave de idempotência)
--   2. hub_comandas              (FOR UPDATE)
--   3. hub_guardians             (FOR UPDATE, quando houver customer_credit)
--   4. hub_receivables           (FOR UPDATE, ordenado por id ASC)
--   5. hub_payments              (FOR UPDATE, ordenado por id ASC)
--   6. hub_receivable_lines      (FOR UPDATE, ordenado por id ASC)
--   7. hub_customer_package_balances (FOR UPDATE, ordenado por id ASC)
--   8. hub_inventory_lots        (FOR UPDATE, ordenado por id ASC)

-- ============================================================================
-- A.1. Idempotência: ampliar CHECK de operações
-- ============================================================================

ALTER TABLE public.hub_financial_idempotency_requests
  DROP CONSTRAINT IF EXISTS hub_financial_idempotency_requests_operation_check;

ALTER TABLE public.hub_financial_idempotency_requests
  ADD CONSTRAINT hub_financial_idempotency_requests_operation_check
  CHECK (operation IN (
    'add_line',
    'complementary_receivable',
    'remove_line',
    'cancel_receivable',
    'resolve_comanda_cancellation',
    'add_comanda_extras',
    'reverse_preventive',
    'update_series_discount',
    'settle_comanda',
    'reverse_payment_transaction',
    'apply_comanda_items_change'
  ));

-- ============================================================================
-- A.2. hub_payments: settlement_id + payment_transaction_id (ambos opcionais)
-- ============================================================================

ALTER TABLE public.hub_payments
  ADD COLUMN IF NOT EXISTS settlement_id uuid;

ALTER TABLE public.hub_payments
  ADD COLUMN IF NOT EXISTS payment_transaction_id uuid;

CREATE INDEX IF NOT EXISTS idx_hub_payments_settlement
  ON public.hub_payments (clinic_id, settlement_id)
  WHERE settlement_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hub_payments_payment_transaction
  ON public.hub_payments (clinic_id, payment_transaction_id)
  WHERE payment_transaction_id IS NOT NULL;

COMMENT ON COLUMN public.hub_payments.settlement_id IS
  'G-04: idempotency_key do hub_settle_comanda que criou este pagamento (agrupa pagamentos de um settle).';
COMMENT ON COLUMN public.hub_payments.payment_transaction_id IS
  'G-04: id de hub_payment_provider_transactions quando o pagamento veio de uma transação externa (Recebe/InfinitePay).';

-- ============================================================================
-- A.3. hub_comandas: marcação pós-settle para efeitos assíncronos
-- ============================================================================

ALTER TABLE public.hub_comandas
  ADD COLUMN IF NOT EXISTS settlement_effects_pending_at timestamptz;

COMMENT ON COLUMN public.hub_comandas.settlement_effects_pending_at IS
  'G-04: timestamp do settle; sinaliza efeitos assíncronos a aplicar (ex.: fechar comanda, waive, notificações). Limpo pelo worker.';

-- ============================================================================
-- A.4. Unicidade de saldos de pacote por comanda (evita duplo-crédito/redenção)
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_customer_package_balances_comanda_pkg_pet
  ON public.hub_customer_package_balances (
    clinic_id,
    comanda_id,
    package_id,
    COALESCE(pet_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE comanda_id IS NOT NULL AND status IS DISTINCT FROM 'voided';

-- ============================================================================
-- B. Função de hash do estado atual da comanda (preview_token)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.hub_comanda_settlement_state_hash(
  p_clinic_id uuid,
  p_comanda_id uuid
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c_part text;
  v_items_part text;
  v_rec_lines_part text;
  v_rec_part text;
  v_pay_part text;
  v_adj_part text;
BEGIN
  SELECT concat_ws('|',
      'C',
      c.id::text,
      COALESCE(c.discount_amount::text, ''),
      COALESCE(c.total_amount::text, ''),
      COALESCE(c.subtotal_amount::text, ''),
      COALESCE(c.status, ''),
      COALESCE(c.financial_status, '')
    )
  INTO v_c_part
  FROM public.hub_comandas c
  WHERE c.id = p_comanda_id
    AND c.clinic_id = p_clinic_id;

  IF v_c_part IS NULL THEN
    RETURN md5('C|empty');
  END IF;

  SELECT COALESCE(string_agg(line, ';' ORDER BY line), '')
  INTO v_items_part
  FROM (
    SELECT concat_ws('|',
        'I',
        ci.id::text,
        COALESCE(ci.quantity::text, ''),
        COALESCE(ci.unit_amount::text, ''),
        COALESCE(ci.discount_amount::text, ''),
        COALESCE(ci.line_total::text, ''),
        COALESCE(ci.origin_type, ''),
        COALESCE(ci.origin_id::text, ''),
        COALESCE(ci.pet_id::text, ''),
        COALESCE(ci.package_balance_id::text, '')
      ) AS line
    FROM public.hub_comanda_items ci
    WHERE ci.clinic_id = p_clinic_id
      AND ci.comanda_id = p_comanda_id
  ) s;

  SELECT COALESCE(string_agg(line, ';' ORDER BY line), '')
  INTO v_rec_part
  FROM (
    SELECT concat_ws('|',
        'R',
        r.id::text,
        COALESCE(r.status, ''),
        COALESCE(r.final_amount::text, ''),
        COALESCE(r.original_amount::text, ''),
        COALESCE(r.returned_amount::text, ''),
        COALESCE(r.cancel_rebill::text, ''),
        COALESCE(r.parent_receivable_id::text, ''),
        COALESCE(r.header_discount_applied::text, '')
      ) AS line
    FROM public.hub_receivables r
    WHERE r.clinic_id = p_clinic_id
      AND r.comanda_id = p_comanda_id
      AND r.deleted_at IS NULL
  ) s;

  SELECT COALESCE(string_agg(line, ';' ORDER BY line), '')
  INTO v_rec_lines_part
  FROM (
    SELECT concat_ws('|',
        'L',
        rl.id::text,
        rl.receivable_id::text,
        COALESCE(rl.comanda_item_id::text, ''),
        COALESCE(rl.line_total::text, ''),
        COALESCE(rl.covers_comanda_item::text, '')
      ) AS line
    FROM public.hub_receivable_lines rl
    JOIN public.hub_receivables r
      ON r.id = rl.receivable_id
     AND r.clinic_id = p_clinic_id
    WHERE rl.clinic_id = p_clinic_id
      AND r.comanda_id = p_comanda_id
  ) s;

  SELECT COALESCE(string_agg(line, ';' ORDER BY line), '')
  INTO v_pay_part
  FROM (
    SELECT concat_ws('|',
        'P',
        p.id::text,
        p.receivable_id::text,
        COALESCE(p.status, ''),
        COALESCE(p.amount::text, ''),
        COALESCE(p.payment_method, '')
      ) AS line
    FROM public.hub_payments p
    JOIN public.hub_receivables r
      ON r.id = p.receivable_id
     AND r.clinic_id = p_clinic_id
    WHERE p.clinic_id = p_clinic_id
      AND r.comanda_id = p_comanda_id
      AND p.status = 'posted'
  ) s;

  SELECT COALESCE(string_agg(line, ';' ORDER BY line), '')
  INTO v_adj_part
  FROM (
    SELECT concat_ws('|',
        'A',
        a.id::text,
        a.receivable_id::text,
        COALESCE(a.adjustment_type, ''),
        COALESCE(a.amount::text, '')
      ) AS line
    FROM public.hub_financial_adjustments a
    JOIN public.hub_receivables r
      ON r.id = a.receivable_id
     AND r.clinic_id = p_clinic_id
    WHERE a.clinic_id = p_clinic_id
      AND r.comanda_id = p_comanda_id
  ) s;

  RETURN md5(concat_ws('||',
    v_c_part,
    v_items_part,
    v_rec_part,
    v_rec_lines_part,
    v_pay_part,
    v_adj_part
  ));
END;
$$;

COMMENT ON FUNCTION public.hub_comanda_settlement_state_hash(uuid, uuid) IS
  'G-04: hash estável do estado financeiro observável de uma comanda (comanda+itens+recebíveis+linhas+pagamentos posted+ajustes). Usado como preview_token do settle.';

-- ============================================================================
-- C. hub_settle_comanda: fatura + posta pagamentos em UMA transação
-- ============================================================================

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
      p_payment_date := now(),
      p_effective_payment_date := NULL,
      p_notes := v_alloc_notes,
      p_idempotency_key := v_alloc_idem,
      p_tendered_amount := v_alloc_tendered,
      p_change_amount := v_alloc_change,
      p_posting_kind := 'operational',
      p_payment_timing := 'on_checkout',
      p_correction_reason := NULL,
      p_corrected_by_user_id := NULL,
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

COMMENT ON FUNCTION public.hub_settle_comanda(
  uuid, uuid, uuid, text, text, text, uuid, jsonb, jsonb, jsonb, date, boolean, uuid[]
) IS 'G-04: fatura (via hub_checkout_comanda_bill), posta pagamentos (via hub_post_payment), redime pacotes, supersede intents e marca handoff financeiro — tudo em uma única transação atômica protegida por state hash + idempotência.';

-- ============================================================================
-- D. hub_apply_comanda_items_change: editar itens de comanda aberta
-- ============================================================================

CREATE OR REPLACE FUNCTION public.hub_apply_comanda_items_change(
  p_clinic_id uuid,
  p_comanda_id uuid,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_delete_ids uuid[] DEFAULT ARRAY[]::uuid[],
  p_upserts jsonb DEFAULT '[]'::jsonb,
  p_expected_state_hash text DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL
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
  v_up jsonb;
  v_up_id uuid;
  v_subtotal numeric(14, 2);
  v_discount numeric(14, 2);
  v_total numeric(14, 2);
  v_response jsonb;
  v_affected_item_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  IF p_idempotency_key IS NULL
     OR NULLIF(trim(COALESCE(p_payload_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key e payload_hash obrigatórios' USING ERRCODE = 'P0001';
  END IF;
  IF p_delete_ids IS NULL THEN
    p_delete_ids := ARRAY[]::uuid[];
  END IF;
  IF p_upserts IS NULL OR jsonb_typeof(p_upserts) <> 'array' THEN
    p_upserts := '[]'::jsonb;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_idem:apply_comanda_items_change:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_req
  FROM public.hub_financial_idempotency_requests
  WHERE clinic_id = p_clinic_id
    AND operation = 'apply_comanda_items_change'
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_req.response || jsonb_build_object('replayed', true);
  END IF;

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

  PERFORM 1
  FROM public.hub_comanda_items
  WHERE clinic_id = p_clinic_id
    AND comanda_id = p_comanda_id
  ORDER BY id ASC
  FOR UPDATE;

  -- Confere hash opcional
  IF p_expected_state_hash IS NOT NULL AND p_expected_state_hash <> '' THEN
    v_actual_hash := public.hub_comanda_settlement_state_hash(p_clinic_id, p_comanda_id);
    IF v_actual_hash IS DISTINCT FROM p_expected_state_hash THEN
      RAISE EXCEPTION 'BALANCE_CHANGED: Estado da comanda mudou (hash atual: %, esperado: %).',
        v_actual_hash, p_expected_state_hash
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Bloqueia DELETE de itens já faturados em recebível ativo
  IF array_length(p_delete_ids, 1) IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM public.hub_receivable_lines rl
      JOIN public.hub_receivables r
        ON r.id = rl.receivable_id
       AND r.clinic_id = p_clinic_id
      WHERE rl.clinic_id = p_clinic_id
        AND rl.comanda_item_id = ANY (p_delete_ids)
        AND rl.covers_comanda_item = true
        AND r.status <> 'cancelled'
    ) THEN
      RAISE EXCEPTION 'COMANDA_ITEM_INVOICED: Um ou mais itens já foram faturados em recebível ativo e não podem ser removidos.'
        USING ERRCODE = 'P0001';
    END IF;

    DELETE FROM public.hub_comanda_items
    WHERE clinic_id = p_clinic_id
      AND comanda_id = p_comanda_id
      AND id = ANY (p_delete_ids);
  END IF;

  -- UPSERT dos itens informados (chave: id, se vier)
  FOR v_up IN SELECT value FROM jsonb_array_elements(p_upserts)
  LOOP
    v_up_id := NULLIF(v_up->>'id', '')::uuid;

    IF v_up_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.hub_comanda_items
      WHERE id = v_up_id
        AND clinic_id = p_clinic_id
        AND comanda_id = p_comanda_id
    ) THEN
      UPDATE public.hub_comanda_items
      SET
        pet_id = COALESCE(NULLIF(v_up->>'pet_id', '')::uuid, pet_id),
        item_kind = COALESCE(NULLIF(v_up->>'item_kind', ''), item_kind),
        hub_service_type_id = CASE WHEN v_up ? 'hub_service_type_id'
          THEN NULLIF(v_up->>'hub_service_type_id', '')::uuid ELSE hub_service_type_id END,
        hub_inventory_item_id = CASE WHEN v_up ? 'hub_inventory_item_id'
          THEN NULLIF(v_up->>'hub_inventory_item_id', '')::uuid ELSE hub_inventory_item_id END,
        hub_inventory_lot_id = CASE WHEN v_up ? 'hub_inventory_lot_id'
          THEN NULLIF(v_up->>'hub_inventory_lot_id', '')::uuid ELSE hub_inventory_lot_id END,
        description = COALESCE(NULLIF(v_up->>'description', ''), description),
        quantity = COALESCE((v_up->>'quantity')::numeric, quantity),
        unit_amount = COALESCE(round((v_up->>'unit_amount')::numeric, 2), unit_amount),
        discount_amount = COALESCE(round((v_up->>'discount_amount')::numeric, 2), discount_amount),
        line_total = COALESCE(round((v_up->>'line_total')::numeric, 2), line_total),
        service_date = CASE WHEN v_up ? 'service_date'
          THEN NULLIF(v_up->>'service_date', '')::date ELSE service_date END,
        origin_type = CASE WHEN v_up ? 'origin_type'
          THEN NULLIF(v_up->>'origin_type', '') ELSE origin_type END,
        origin_id = CASE WHEN v_up ? 'origin_id'
          THEN NULLIF(v_up->>'origin_id', '')::uuid ELSE origin_id END,
        sort_order = COALESCE((v_up->>'sort_order')::smallint, sort_order),
        package_balance_id = CASE WHEN v_up ? 'package_balance_id'
          THEN NULLIF(v_up->>'package_balance_id', '')::uuid ELSE package_balance_id END
      WHERE id = v_up_id
        AND clinic_id = p_clinic_id
        AND comanda_id = p_comanda_id;

      v_affected_item_ids := array_append(v_affected_item_ids, v_up_id);
    ELSE
      INSERT INTO public.hub_comanda_items (
        id, clinic_id, comanda_id, pet_id, item_kind,
        hub_service_type_id, hub_inventory_item_id, hub_inventory_lot_id,
        description, quantity, unit_amount, discount_amount, line_total,
        service_date, origin_type, origin_id, sort_order, package_balance_id
      ) VALUES (
        COALESCE(v_up_id, gen_random_uuid()),
        p_clinic_id,
        p_comanda_id,
        NULLIF(v_up->>'pet_id', '')::uuid,
        COALESCE(NULLIF(v_up->>'item_kind', ''), 'service'),
        NULLIF(v_up->>'hub_service_type_id', '')::uuid,
        NULLIF(v_up->>'hub_inventory_item_id', '')::uuid,
        NULLIF(v_up->>'hub_inventory_lot_id', '')::uuid,
        COALESCE(v_up->>'description', ''),
        COALESCE((v_up->>'quantity')::numeric, 1),
        round(COALESCE((v_up->>'unit_amount')::numeric, 0), 2),
        round(COALESCE((v_up->>'discount_amount')::numeric, 0), 2),
        round(COALESCE((v_up->>'line_total')::numeric, 0), 2),
        NULLIF(v_up->>'service_date', '')::date,
        NULLIF(v_up->>'origin_type', ''),
        NULLIF(v_up->>'origin_id', '')::uuid,
        COALESCE((v_up->>'sort_order')::smallint, 0),
        NULLIF(v_up->>'package_balance_id', '')::uuid
      )
      RETURNING id INTO v_up_id;

      v_affected_item_ids := array_append(v_affected_item_ids, v_up_id);
    END IF;
  END LOOP;

  -- Recalcula totais da comanda a partir dos itens atuais (preserva discount_amount do cabeçalho)
  SELECT
    round(COALESCE(SUM(line_total), 0), 2)
  INTO v_subtotal
  FROM public.hub_comanda_items
  WHERE clinic_id = p_clinic_id
    AND comanda_id = p_comanda_id;

  v_discount := round(COALESCE(v_comanda.discount_amount, 0), 2);
  v_total := round(GREATEST(0, v_subtotal - v_discount), 2);

  UPDATE public.hub_comandas
  SET
    subtotal_amount = v_subtotal,
    total_amount = v_total
  WHERE id = p_comanda_id
    AND clinic_id = p_clinic_id;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'deleted', to_jsonb(p_delete_ids),
    'affected_item_ids', to_jsonb(v_affected_item_ids),
    'subtotal_amount', v_subtotal,
    'discount_amount', v_discount,
    'total_amount', v_total
  );

  INSERT INTO public.hub_financial_idempotency_requests (
    clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, 'apply_comanda_items_change', p_idempotency_key, p_comanda_id, p_payload_hash, v_response, p_actor_user_id
  );

  RETURN v_response;
END;
$$;

COMMENT ON FUNCTION public.hub_apply_comanda_items_change(
  uuid, uuid, uuid, text, uuid[], jsonb, text, uuid
) IS 'G-04: delete + upsert atômicos de itens em comanda aberta; bloqueia remoção de itens já faturados; recalcula totais; idempotente.';

-- ============================================================================
-- E. hub_set_comanda_status: transição controlada de status
-- ============================================================================

CREATE OR REPLACE FUNCTION public.hub_set_comanda_status(
  p_clinic_id uuid,
  p_comanda_id uuid,
  p_from_status text,
  p_to_status text,
  p_reason text DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_comanda public.hub_comandas%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF p_from_status IS NULL OR p_to_status IS NULL THEN
    RAISE EXCEPTION 'from_status e to_status obrigatórios' USING ERRCODE = 'P0001';
  END IF;
  IF p_to_status NOT IN ('aberta', 'fechada', 'cancelada') THEN
    RAISE EXCEPTION 'to_status inválido (aberta|fechada|cancelada)' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_comanda
  FROM public.hub_comandas
  WHERE id = p_comanda_id
    AND clinic_id = p_clinic_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comanda não encontrada' USING ERRCODE = 'P0002';
  END IF;

  IF v_comanda.status IS DISTINCT FROM p_from_status THEN
    RAISE EXCEPTION 'COMANDA_STATUS_CONFLICT: status atual é %, esperado %',
      v_comanda.status, p_from_status
      USING ERRCODE = 'P0001';
  END IF;

  IF p_from_status = p_to_status THEN
    RETURN jsonb_build_object(
      'ok', true,
      'comanda_id', p_comanda_id,
      'status', v_comanda.status,
      'noop', true
    );
  END IF;

  UPDATE public.hub_comandas
  SET
    status = p_to_status,
    closed_at = CASE
      WHEN p_to_status = 'fechada' THEN COALESCE(closed_at, v_now)
      WHEN p_to_status = 'aberta' THEN NULL
      ELSE closed_at
    END
  WHERE id = p_comanda_id
    AND clinic_id = p_clinic_id;

  RETURN jsonb_build_object(
    'ok', true,
    'comanda_id', p_comanda_id,
    'from_status', p_from_status,
    'to_status', p_to_status,
    'reason', p_reason
  );
END;
$$;

COMMENT ON FUNCTION public.hub_set_comanda_status(uuid, uuid, text, text, text, uuid) IS
  'G-04: transição controlada de status da comanda (lock + CAS from_status); gerencia closed_at.';

-- ============================================================================
-- F. hub_reverse_payment_transaction: estorna todos os pagamentos de uma
--    transação externa (Petmi Recebe / InfinitePay) em uma única operação.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.hub_reverse_payment_transaction(
  p_clinic_id uuid,
  p_payment_transaction_id uuid,
  p_reason text,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_actor_user_id uuid DEFAULT NULL,
  p_mode text DEFAULT 'full'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.hub_financial_idempotency_requests%ROWTYPE;
  v_rec_ids uuid[];
  v_rec_id uuid;
  v_pay RECORD;
  v_reversed_ids uuid[] := ARRAY[]::uuid[];
  v_reverse_result jsonb;
  v_response jsonb;
BEGIN
  IF p_idempotency_key IS NULL
     OR NULLIF(trim(COALESCE(p_payload_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key e payload_hash obrigatórios' USING ERRCODE = 'P0001';
  END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Motivo obrigatório (mín. 3 caracteres)' USING ERRCODE = 'P0001';
  END IF;
  IF p_mode NOT IN ('full') THEN
    RAISE EXCEPTION 'mode inválido (apenas full suportado nesta versão)' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_idem:reverse_payment_transaction:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
  );

  SELECT * INTO v_req
  FROM public.hub_financial_idempotency_requests
  WHERE clinic_id = p_clinic_id
    AND operation = 'reverse_payment_transaction'
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_req.payload_hash IS DISTINCT FROM p_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: idempotency_key já usada com payload diferente'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_req.response || jsonb_build_object('replayed', true);
  END IF;

  -- Coleta recebíveis distintos afetados e aplica lock na ordem canônica (ASC)
  SELECT COALESCE(array_agg(DISTINCT p.receivable_id ORDER BY p.receivable_id), ARRAY[]::uuid[])
  INTO v_rec_ids
  FROM public.hub_payments p
  WHERE p.clinic_id = p_clinic_id
    AND p.payment_transaction_id = p_payment_transaction_id
    AND p.status = 'posted';

  IF v_rec_ids IS NULL OR array_length(v_rec_ids, 1) IS NULL THEN
    v_response := jsonb_build_object(
      'ok', true,
      'replayed', false,
      'reversed_payment_ids', '[]'::jsonb,
      'warning', 'Nenhum pagamento posted encontrado para esta transação.'
    );

    INSERT INTO public.hub_financial_idempotency_requests (
      clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
    ) VALUES (
      p_clinic_id, 'reverse_payment_transaction', p_idempotency_key, p_payment_transaction_id,
      p_payload_hash, v_response, p_actor_user_id
    );

    RETURN v_response;
  END IF;

  FOREACH v_rec_id IN ARRAY v_rec_ids LOOP
    PERFORM 1 FROM public.hub_receivables
    WHERE id = v_rec_id AND clinic_id = p_clinic_id
    FOR UPDATE;
  END LOOP;

  -- Estorna cada pagamento em ordem estável (receivable, payment_id)
  FOR v_pay IN
    SELECT p.*
    FROM public.hub_payments p
    WHERE p.clinic_id = p_clinic_id
      AND p.payment_transaction_id = p_payment_transaction_id
      AND p.status = 'posted'
    ORDER BY p.receivable_id ASC, p.id ASC
  LOOP
    v_reverse_result := public.hub_reverse_payment(
      p_payment_id := v_pay.id,
      p_clinic_id := p_clinic_id,
      p_user_id := p_actor_user_id,
      p_reason := trim(p_reason),
      p_mode := 'payment_reversal',
      p_refund_method := NULL,
      p_refund_effective_date := NULL
    );

    IF (v_reverse_result->>'ok')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Falha ao estornar pagamento %: %', v_pay.id, v_reverse_result
        USING ERRCODE = 'P0001';
    END IF;

    v_reversed_ids := array_append(v_reversed_ids, v_pay.id);
  END LOOP;

  v_response := jsonb_build_object(
    'ok', true,
    'replayed', false,
    'payment_transaction_id', p_payment_transaction_id,
    'reversed_payment_ids', to_jsonb(v_reversed_ids),
    'receivable_ids', to_jsonb(v_rec_ids)
  );

  INSERT INTO public.hub_financial_idempotency_requests (
    clinic_id, operation, idempotency_key, resource_id, payload_hash, response, created_by_user_id
  ) VALUES (
    p_clinic_id, 'reverse_payment_transaction', p_idempotency_key, p_payment_transaction_id,
    p_payload_hash, v_response, p_actor_user_id
  );

  RETURN v_response;
END;
$$;

COMMENT ON FUNCTION public.hub_reverse_payment_transaction(
  uuid, uuid, text, uuid, text, uuid, text
) IS 'G-04: estorna todos os pagamentos vinculados a um payment_transaction_id (uma transação externa) em uma única operação idempotente.';

-- ============================================================================
-- G. REPLACE hub_allocate_provider_transaction:
--      - Trava hub_comandas e hub_receivables antes do loop de alocação
--      - Grava payment_transaction_id em hub_payments após hub_post_payment
-- ============================================================================

CREATE OR REPLACE FUNCTION public.hub_allocate_provider_transaction(
  p_clinic_id uuid,
  p_provider_transaction_id uuid,
  p_payment_method text,
  p_created_by_user_id uuid DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_txn public.hub_payment_provider_transactions%ROWTYPE;
  v_intent public.hub_payment_intents%ROWTYPE;
  v_alloc RECORD;
  v_remaining_alloc numeric(14,2);
  v_due numeric(14,2);
  v_pay_amount numeric(14,2);
  v_result jsonb;
  v_payment_ids uuid[] := ARRAY[]::uuid[];
  v_idem uuid;
  v_allocated_total numeric(14,2) := 0;
  v_target numeric(14,2);
  v_method text;
  v_rec_ids uuid[];
  v_rec_id uuid;
  v_comanda_ids uuid[];
  v_comanda_id uuid;
  v_payment_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('hub_allocate_provider_txn:' || p_clinic_id::text || ':' || p_provider_transaction_id::text, 0)
  );

  SELECT * INTO v_txn
  FROM public.hub_payment_provider_transactions
  WHERE id = p_provider_transaction_id
    AND clinic_id = p_clinic_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transação do provedor não encontrada' USING ERRCODE = 'P0002';
  END IF;

  IF v_txn.provider_status <> 'paid' THEN
    RAISE EXCEPTION 'Transação do provedor não está paid' USING ERRCODE = 'P0001';
  END IF;

  IF v_txn.accounting_status = 'allocated' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'replayed', true,
      'accounting_status', v_txn.accounting_status,
      'ledger_payment_ids', to_jsonb(v_txn.ledger_payment_ids)
    );
  END IF;

  v_method := COALESCE(NULLIF(trim(p_payment_method), ''), 'pix');
  IF v_method NOT IN ('pix', 'credit_card', 'debit_card', 'payment_link') THEN
    RAISE EXCEPTION 'Método de pagamento inválido para Recebe' USING ERRCODE = 'P0001';
  END IF;

  v_target := round((v_txn.amount_cents::numeric / 100.0), 2);
  v_remaining_alloc := v_target;

  IF v_txn.intent_id IS NOT NULL THEN
    SELECT * INTO v_intent
    FROM public.hub_payment_intents
    WHERE id = v_txn.intent_id
      AND clinic_id = p_clinic_id
    FOR UPDATE;
  END IF;

  -- Pré-lock da ordem canônica: comandas -> recebíveis -> (payments no hub_post_payment).
  -- Impede deadlock contra hub_settle_comanda / hub_checkout_comanda_bill que também
  -- travam comanda antes de receivable.
  SELECT COALESCE(array_agg(DISTINCT r.comanda_id ORDER BY r.comanda_id), ARRAY[]::uuid[])
  INTO v_comanda_ids
  FROM public.hub_payment_intent_allocations a
  JOIN public.hub_receivables r
    ON r.id = a.receivable_id
   AND r.clinic_id = p_clinic_id
  WHERE a.intent_id = v_txn.intent_id
    AND a.clinic_id = p_clinic_id
    AND r.comanda_id IS NOT NULL;

  IF v_comanda_ids IS NOT NULL THEN
    FOREACH v_comanda_id IN ARRAY v_comanda_ids LOOP
      PERFORM 1 FROM public.hub_comandas
      WHERE id = v_comanda_id AND clinic_id = p_clinic_id AND deleted_at IS NULL
      FOR UPDATE;
    END LOOP;
  END IF;

  SELECT COALESCE(array_agg(DISTINCT a.receivable_id ORDER BY a.receivable_id), ARRAY[]::uuid[])
  INTO v_rec_ids
  FROM public.hub_payment_intent_allocations a
  WHERE a.intent_id = v_txn.intent_id
    AND a.clinic_id = p_clinic_id;

  IF v_rec_ids IS NOT NULL THEN
    FOREACH v_rec_id IN ARRAY v_rec_ids LOOP
      PERFORM 1 FROM public.hub_receivables
      WHERE id = v_rec_id AND clinic_id = p_clinic_id
      FOR UPDATE;
    END LOOP;
  END IF;

  -- Loop de alocação (preserva sort_order original do intent)
  FOR v_alloc IN
    SELECT a.*
    FROM public.hub_payment_intent_allocations a
    WHERE a.intent_id = v_txn.intent_id
      AND a.clinic_id = p_clinic_id
    ORDER BY a.sort_order ASC, a.receivable_id ASC
    FOR UPDATE OF a
  LOOP
    EXIT WHEN v_remaining_alloc <= 0.009;

    SELECT round(
      r.final_amount - public.hub_net_paid_effective(r.id),
      2
    )
    INTO v_due
    FROM public.hub_receivables r
    WHERE r.id = v_alloc.receivable_id
      AND r.clinic_id = p_clinic_id;

    IF NOT FOUND OR v_due IS NULL OR v_due <= 0.009 THEN
      CONTINUE;
    END IF;

    v_pay_amount := LEAST(v_remaining_alloc, v_due, round(v_alloc.allocated_amount, 2));
    IF v_pay_amount <= 0.009 THEN
      CONTINUE;
    END IF;

    v_idem := (
      substr(md5(p_provider_transaction_id::text || ':' || v_alloc.receivable_id::text), 1, 8) || '-' ||
      substr(md5(p_provider_transaction_id::text || ':' || v_alloc.receivable_id::text), 9, 4) || '-' ||
      '5' || substr(md5(p_provider_transaction_id::text || ':' || v_alloc.receivable_id::text), 13, 3) || '-' ||
      'a' || substr(md5(p_provider_transaction_id::text || ':' || v_alloc.receivable_id::text), 17, 3) || '-' ||
      substr(md5(p_provider_transaction_id::text || ':' || v_alloc.receivable_id::text), 21, 12)
    )::uuid;

    v_result := public.hub_post_payment(
      p_clinic_id := p_clinic_id,
      p_receivable_id := v_alloc.receivable_id,
      p_amount := v_pay_amount,
      p_payment_method := v_method,
      p_created_by_user_id := p_created_by_user_id,
      p_cash_session_id := NULL,
      p_installments := GREATEST(1, COALESCE(v_txn.installments, 1)),
      p_payment_date := now(),
      p_notes := COALESCE(p_notes, 'Petmi Recebe / InfinitePay'),
      p_idempotency_key := v_idem,
      p_card_fee_rate_percent := NULL,
      p_card_fee_amount := NULL,
      p_net_amount := NULL
    );

    IF (v_result->>'ok')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Falha ao postar pagamento: %', v_result USING ERRCODE = 'P0001';
    END IF;

    v_payment_id := ((v_result->'payment')->>'id')::uuid;
    v_payment_ids := array_append(v_payment_ids, v_payment_id);

    UPDATE public.hub_payments
    SET external_reference = COALESCE(NULLIF(external_reference, ''), v_txn.transaction_nsu),
        payment_transaction_id = COALESCE(payment_transaction_id, p_provider_transaction_id)
    WHERE id = v_payment_id
      AND clinic_id = p_clinic_id;

    v_remaining_alloc := round(v_remaining_alloc - v_pay_amount, 2);
    v_allocated_total := round(v_allocated_total + v_pay_amount, 2);
  END LOOP;

  IF v_allocated_total <= 0.009 THEN
    UPDATE public.hub_payment_provider_transactions
    SET accounting_status = 'needs_review',
        updated_at = now()
    WHERE id = v_txn.id;

    RETURN jsonb_build_object(
      'ok', true,
      'replayed', false,
      'accounting_status', 'needs_review',
      'allocated_total', v_allocated_total,
      'unallocated_remaining', v_target,
      'ledger_payment_ids', '[]'::jsonb
    );
  ELSIF v_remaining_alloc > 0.009 THEN
    UPDATE public.hub_payment_provider_transactions
    SET accounting_status = 'partially_allocated',
        ledger_payment_ids = v_payment_ids,
        updated_at = now()
    WHERE id = v_txn.id;

    RETURN jsonb_build_object(
      'ok', true,
      'replayed', false,
      'accounting_status', 'partially_allocated',
      'allocated_total', v_allocated_total,
      'unallocated_remaining', v_remaining_alloc,
      'ledger_payment_ids', to_jsonb(v_payment_ids)
    );
  ELSE
    UPDATE public.hub_payment_provider_transactions
    SET accounting_status = 'allocated',
        ledger_payment_ids = v_payment_ids,
        updated_at = now()
    WHERE id = v_txn.id;

    RETURN jsonb_build_object(
      'ok', true,
      'replayed', false,
      'accounting_status', 'allocated',
      'allocated_total', v_allocated_total,
      'unallocated_remaining', 0,
      'ledger_payment_ids', to_jsonb(v_payment_ids)
    );
  END IF;
END;
$$;

COMMENT ON FUNCTION public.hub_allocate_provider_transaction(uuid, uuid, text, uuid, text) IS
  'G-04: aloca transação Recebe confirmada em recebíveis do intent (via hub_post_payment, fees null); trava comanda + recebíveis antes do loop e grava payment_transaction_id.';

-- ============================================================================
-- H. Permissões: RPCs expostas EXCLUSIVAMENTE ao service_role
-- ============================================================================

REVOKE ALL ON FUNCTION public.hub_comanda_settlement_state_hash(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_comanda_settlement_state_hash(uuid, uuid)
  TO service_role;

REVOKE ALL ON FUNCTION public.hub_settle_comanda(
  uuid, uuid, uuid, text, text, text, uuid, jsonb, jsonb, jsonb, date, boolean, uuid[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_settle_comanda(
  uuid, uuid, uuid, text, text, text, uuid, jsonb, jsonb, jsonb, date, boolean, uuid[]
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_apply_comanda_items_change(
  uuid, uuid, uuid, text, uuid[], jsonb, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_apply_comanda_items_change(
  uuid, uuid, uuid, text, uuid[], jsonb, text, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_set_comanda_status(
  uuid, uuid, text, text, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_set_comanda_status(
  uuid, uuid, text, text, text, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_reverse_payment_transaction(
  uuid, uuid, text, uuid, text, uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_reverse_payment_transaction(
  uuid, uuid, text, uuid, text, uuid, text
) TO service_role;

REVOKE ALL ON FUNCTION public.hub_allocate_provider_transaction(
  uuid, uuid, text, uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_allocate_provider_transaction(
  uuid, uuid, text, uuid, text
) TO service_role;

NOTIFY pgrst, 'reload schema';
