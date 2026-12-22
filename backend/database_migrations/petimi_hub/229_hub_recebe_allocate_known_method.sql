-- PetMi Recebe A1 — alocação recusa método desconhecido e não o classifica como Pix.
-- Não aplicar em staging ou produção sem autorização.
-- Pré-requisito: 205 (versão vigente de hub_allocate_provider_transaction).
-- Preserva assinatura, locks, idempotência e replay de transação já alocada.
-- Aplicação anterior que já envia pix, credit_card ou debit_card continua alocando.
-- Chamada com método vazio ou desconhecido passa a falhar, em vez de gravar Pix.
-- Nota padrão do ledger segue o provedor da transação quando p_notes é nulo.
--
-- Rollback: reaplicar o bloco G da migration 205.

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
  v_notes text;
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

  v_method := NULLIF(trim(p_payment_method), '');
  IF v_method IS NULL OR v_method NOT IN ('pix', 'credit_card', 'debit_card', 'payment_link') THEN
    RAISE EXCEPTION 'Método de pagamento desconhecido para Recebe'
      USING ERRCODE = 'P0001', HINT = 'RECEBE_METHOD_UNKNOWN';
  END IF;

  v_notes := COALESCE(
    NULLIF(trim(p_notes), ''),
    CASE v_txn.provider
      WHEN 'mercadopago' THEN 'Petmi Recebe / Mercado Pago'
      ELSE 'Petmi Recebe / InfinitePay'
    END
  );

  v_target := round((v_txn.amount_cents::numeric / 100.0), 2);
  v_remaining_alloc := v_target;

  IF v_txn.intent_id IS NOT NULL THEN
    SELECT * INTO v_intent
    FROM public.hub_payment_intents
    WHERE id = v_txn.intent_id
      AND clinic_id = p_clinic_id
    FOR UPDATE;
  END IF;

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
      p_notes := v_notes,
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
  'A1: aloca transação Recebe confirmada; método desconhecido não vira Pix; nota padrão segue o provedor.';

REVOKE ALL ON FUNCTION public.hub_allocate_provider_transaction(
  uuid, uuid, text, uuid, text
) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.hub_allocate_provider_transaction(uuid, uuid, text, uuid, text) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.hub_allocate_provider_transaction(uuid, uuid, text, uuid, text) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.hub_allocate_provider_transaction(uuid, uuid, text, uuid, text) TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
