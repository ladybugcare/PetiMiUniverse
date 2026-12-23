-- PetMi Recebe A5 — baixa manual bloqueada enquanto a cobrança Mercado Pago continuar pagável.
-- Não aplicar em staging ou produção sem autorização.
-- Pré-requisitos: 225, 226, 228, 237.
-- Não cria cobrança, não chama o Mercado Pago, não altera InfinitePay nem InfiniteTap.
-- A expiração local do link Mercado Pago não prova impossibilidade de pagamento externo.
-- A liquidação autoritativa da A6 não recebe bypass nesta migration.
--
-- Rollback:
--   reaplicar hub_recebe_guard_manual_payment e o trigger BEFORE INSERT da migration 225;
--   reaplicar os privilégios da 226.

CREATE OR REPLACE FUNCTION public.hub_recebe_guard_manual_payment()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_keys text[];
  v_reason text;
  v_intent RECORD;
  v_allocation_txn uuid;
  v_allocation boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Estorno, settlement_id e demais mutações de um pagamento já posted
    -- continuam no fluxo existente. Só reavalia quando a linha passa a contar
    -- como baixa posted, ou quando o recebível/clínica mudam.
    IF COALESCE(NEW.status, 'posted') <> 'posted' OR NEW.receivable_id IS NULL THEN
      RETURN NEW;
    END IF;
    IF COALESCE(OLD.status, '') = 'posted'
       AND NEW.receivable_id IS NOT DISTINCT FROM OLD.receivable_id
       AND NEW.clinic_id IS NOT DISTINCT FROM OLD.clinic_id
    THEN
      RETURN NEW;
    END IF;
  ELSIF COALESCE(NEW.status, 'posted') <> 'posted' OR NEW.receivable_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT array_agg(k)
    INTO v_keys
  FROM (
    SELECT 'hub_recebe_receivable:' || NEW.clinic_id::text || ':' || NEW.receivable_id::text AS k
    UNION
    SELECT 'hub_recebe_source:' || i.clinic_id::text || ':' || i.source_type || ':' || i.source_id::text
    FROM public.hub_payment_intents i
    WHERE i.clinic_id = NEW.clinic_id
      AND i.id IN (SELECT public.hub_recebe_receivable_intents(NEW.clinic_id, NEW.receivable_id))
  ) keys;
  PERFORM public.hub_recebe_lock_keys(v_keys);

  IF NEW.idempotency_key IS NOT NULL THEN
    SELECT t.id
      INTO v_allocation_txn
    FROM public.hub_payment_provider_transactions t
    WHERE t.clinic_id = NEW.clinic_id
      AND NEW.idempotency_key = public.hub_recebe_allocation_idempotency(t.id, NEW.receivable_id)
      AND (
        t.intent_id IS NULL
        OR t.intent_id IN (SELECT public.hub_recebe_receivable_intents(NEW.clinic_id, NEW.receivable_id))
        OR EXISTS (
          SELECT 1
          FROM public.hub_payment_intent_allocations a
          WHERE a.intent_id = t.intent_id
            AND a.clinic_id = t.clinic_id
            AND a.receivable_id = NEW.receivable_id
        )
      )
    LIMIT 1;
    v_allocation := v_allocation_txn IS NOT NULL;
  END IF;

  IF v_allocation THEN
    IF EXISTS (
      SELECT 1
      FROM public.hub_payment_provider_transactions t
      WHERE t.id = v_allocation_txn
        AND t.provider_status = 'refund_reported'
    ) THEN
      RAISE EXCEPTION 'Alocação bloqueada: transação com estorno externo'
        USING ERRCODE = 'P0001', HINT = 'RECEBE_REFUND_NOT_ALLOCATABLE';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.hub_payment_exceptions e
      JOIN public.hub_payment_provider_transactions t ON t.id = v_allocation_txn
      WHERE e.clinic_id = NEW.clinic_id
        AND e.status = 'open'
        AND (
          (
            e.provider_transaction_id = v_allocation_txn
            AND e.kind IN (
              'amount_mismatch', 'method_mismatch', 'installments_mismatch', 'handle_mismatch',
              'document_mismatch', 'nsu_mismatch', 'aut_mismatch', 'tap_warning',
              'tap_return_conflict', 'stale_link_payment', 'intent_already_completed',
              'needs_review', 'nsu_collision', 'external_refund'
            )
          )
          OR (e.kind = 'nsu_collision' AND t.intent_id IS NOT NULL AND e.intent_id = t.intent_id)
        )
    ) THEN
      RAISE EXCEPTION 'Alocação bloqueada: divergência, colisão de NSU ou estorno externo em aberto'
        USING ERRCODE = 'P0001', HINT = 'RECEBE_OPEN_DIVERGENCE';
    END IF;

    RETURN NEW;
  END IF;

  FOR v_intent IN
    SELECT i.id, i.channel, i.status, i.provider
    FROM public.hub_payment_intents i
    WHERE i.clinic_id = NEW.clinic_id
      AND i.id IN (SELECT public.hub_recebe_receivable_intents(NEW.clinic_id, NEW.receivable_id))
  LOOP
    -- Link aberto da InfinitePay continua seguindo o fluxo existente, com ciência na baixa da comanda.
    IF v_intent.channel = 'infinite_tap'
       AND v_intent.status IN ('open', 'creating', 'creation_unknown')
    THEN
      RAISE EXCEPTION 'Baixa manual bloqueada: há cobrança por aproximação em andamento'
        USING ERRCODE = 'P0001', HINT = 'RECEBE_TAP_OPEN';
    END IF;

    -- Mercado Pago: draft, creating, creation_unknown, open e expired ainda podem ser pagos.
    IF v_intent.provider = 'mercadopago'
       AND v_intent.status IN ('draft', 'creating', 'creation_unknown', 'open', 'expired')
    THEN
      RAISE EXCEPTION 'Baixa manual bloqueada: há cobrança Mercado Pago ainda pagável neste recebível'
        USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_CHARGE_OPEN';
    END IF;

    v_reason := public.hub_recebe_intent_block_reason(NEW.clinic_id, v_intent.id);
    IF v_reason IS NOT NULL THEN
      RAISE EXCEPTION 'Baixa manual bloqueada: %', v_reason
        USING ERRCODE = 'P0001', HINT = 'RECEBE_PAYMENT_UNRESOLVED';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_hub_payments_tap_guard ON public.hub_payments;
CREATE TRIGGER trg_hub_payments_tap_guard
  BEFORE INSERT OR UPDATE ON public.hub_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.hub_recebe_guard_manual_payment();

REVOKE ALL ON FUNCTION public.hub_recebe_guard_manual_payment() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.hub_recebe_guard_manual_payment() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.hub_recebe_guard_manual_payment() FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.hub_recebe_guard_manual_payment() TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
