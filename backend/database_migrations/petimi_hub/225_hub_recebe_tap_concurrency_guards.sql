-- Petmi Recebe — proteção transacional contra cobrança concorrente com InfiniteTap.
-- Não aplicar sem autorização.
-- Pré-requisitos: 203, 204, 205, 223 e 224.
-- Não altera dados existentes. Cria funções e triggers.
--
-- Proteções:
--   1. Nova cobrança (Tap ou link) é recusada quando a mesma origem, ou um recebível
--      compartilhado com outra origem (comanda x lote), tem cobrança em andamento,
--      pagamento pendente de alocação/revisão, estorno externo pendente ou Tap usado
--      sem pagamento confirmado.
--   2. Baixa manual é recusada nas mesmas situações e enquanto houver cobrança Tap
--      aberta sobre o recebível. Link aberto mantém o comportamento anterior da baixa.
--   3. A alocação de uma transação InfinitePay é recusada enquanto houver divergência,
--      colisão de NSU ou estorno externo em aberto.
--
-- Rollback:
--   DROP TRIGGER IF EXISTS trg_hub_payments_tap_guard ON public.hub_payments;
--   DROP TRIGGER IF EXISTS trg_hub_payment_intents_tap_guard ON public.hub_payment_intents;
--   DROP FUNCTION IF EXISTS public.hub_recebe_guard_manual_payment();
--   DROP FUNCTION IF EXISTS public.hub_recebe_guard_intent_insert();
--   DROP FUNCTION IF EXISTS public.hub_recebe_intent_receivables(uuid, uuid, text, uuid, jsonb);
--   DROP FUNCTION IF EXISTS public.hub_recebe_receivable_intents(uuid, uuid);
--   DROP FUNCTION IF EXISTS public.hub_recebe_intent_block_reason(uuid, uuid);
--   DROP FUNCTION IF EXISTS public.hub_recebe_tap_source_blocked(uuid, text, uuid);
--   DROP FUNCTION IF EXISTS public.hub_recebe_lock_keys(text[]);
--   DROP FUNCTION IF EXISTS public.hub_recebe_allocation_idempotency(uuid, uuid);

CREATE OR REPLACE FUNCTION public.hub_recebe_allocation_idempotency(
  p_provider_transaction_id uuid,
  p_receivable_id uuid
) RETURNS uuid
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT (
    substr(md5(p_provider_transaction_id::text || ':' || p_receivable_id::text), 1, 8) || '-' ||
    substr(md5(p_provider_transaction_id::text || ':' || p_receivable_id::text), 9, 4) || '-' ||
    '5' || substr(md5(p_provider_transaction_id::text || ':' || p_receivable_id::text), 13, 3) || '-' ||
    'a' || substr(md5(p_provider_transaction_id::text || ':' || p_receivable_id::text), 17, 3) || '-' ||
    substr(md5(p_provider_transaction_id::text || ':' || p_receivable_id::text), 21, 12)
  )::uuid;
$$;

-- Adquire os locks consultivos da transação em ordem estável, evitando deadlock.
CREATE OR REPLACE FUNCTION public.hub_recebe_lock_keys(p_keys text[])
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_key text;
BEGIN
  FOR v_key IN SELECT DISTINCT k FROM unnest(COALESCE(p_keys, ARRAY[]::text[])) AS k WHERE k IS NOT NULL ORDER BY k
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(v_key, 0));
  END LOOP;
END;
$$;

-- Recebíveis ligados a um intent: alocações gravadas, snapshot e origem.
CREATE OR REPLACE FUNCTION public.hub_recebe_intent_receivables(
  p_clinic_id uuid,
  p_intent_id uuid,
  p_source_type text,
  p_source_id uuid,
  p_snapshot jsonb
) RETURNS SETOF uuid
LANGUAGE sql
STABLE
AS $$
  SELECT a.receivable_id
  FROM public.hub_payment_intent_allocations a
  WHERE a.clinic_id = p_clinic_id
    AND a.intent_id = p_intent_id
  UNION
  SELECT (item->>'receivable_id')::uuid
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(p_snapshot) = 'array' THEN p_snapshot ELSE '[]'::jsonb END
  ) AS item
  WHERE item->>'receivable_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  UNION
  SELECT r.id
  FROM public.hub_receivables r
  WHERE p_source_type = 'comanda'
    AND r.clinic_id = p_clinic_id
    AND r.comanda_id = p_source_id
  UNION
  SELECT b.receivable_id
  FROM public.hub_charge_bundle_items b
  WHERE p_source_type = 'charge_bundle'
    AND b.bundle_id = p_source_id;
$$;

-- Intents da clínica ligados a um recebível, inclusive por comanda ou lote.
CREATE OR REPLACE FUNCTION public.hub_recebe_receivable_intents(
  p_clinic_id uuid,
  p_receivable_id uuid
) RETURNS SETOF uuid
LANGUAGE sql
STABLE
AS $$
  SELECT i.id
  FROM public.hub_payment_intents i
  WHERE i.clinic_id = p_clinic_id
    AND p_receivable_id IN (
      SELECT public.hub_recebe_intent_receivables(i.clinic_id, i.id, i.source_type, i.source_id, i.items_snapshot)
    );
$$;

-- Motivo pelo qual um intent impede nova cobrança, ou NULL.
CREATE OR REPLACE FUNCTION public.hub_recebe_intent_block_reason(
  p_clinic_id uuid,
  p_intent_id uuid
) RETURNS text
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_intent public.hub_payment_intents%ROWTYPE;
  v_reason text;
BEGIN
  SELECT * INTO v_intent
  FROM public.hub_payment_intents
  WHERE id = p_intent_id
    AND clinic_id = p_clinic_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT 'unresolved_payment'
    INTO v_reason
  FROM public.hub_payment_provider_transactions t
  WHERE t.clinic_id = p_clinic_id
    AND t.intent_id = p_intent_id
    AND t.provider_status <> 'refund_reported'
    AND t.accounting_status IN ('unallocated', 'partially_allocated', 'needs_review')
  LIMIT 1;
  IF v_reason IS NOT NULL THEN
    RETURN v_reason;
  END IF;

  SELECT 'external_refund'
    INTO v_reason
  FROM public.hub_payment_provider_transactions t
  WHERE t.clinic_id = p_clinic_id
    AND t.intent_id = p_intent_id
    AND t.provider_status = 'refund_reported'
    AND NOT EXISTS (
      SELECT 1
      FROM public.hub_payment_exceptions e
      WHERE e.clinic_id = t.clinic_id
        AND e.provider_transaction_id = t.id
        AND e.kind = 'external_refund'
        AND e.status IN ('resolved', 'ignored')
    )
  LIMIT 1;
  IF v_reason IS NOT NULL THEN
    RETURN v_reason;
  END IF;

  IF v_intent.channel = 'infinite_tap'
     AND v_intent.status IN ('open', 'expired', 'cancelled_locally', 'superseded')
     AND EXISTS (
       SELECT 1
       FROM public.hub_payment_tap_handoffs h
       WHERE h.intent_id = v_intent.id
         AND h.clinic_id = v_intent.clinic_id
         AND (h.claimed_at IS NOT NULL OR h.status IN ('claimed', 'returned'))
     )
     AND NOT EXISTS (
       SELECT 1
       FROM public.hub_payment_provider_transactions t
       WHERE t.intent_id = v_intent.id
         AND t.clinic_id = v_intent.clinic_id
     )
     AND NOT EXISTS (
       SELECT 1
       FROM public.hub_payment_intent_events e
       WHERE e.intent_id = v_intent.id
         AND e.clinic_id = v_intent.clinic_id
         AND e.event_type = 'tap_no_payment_confirmed'
     )
  THEN
    RETURN 'tap_payment_unconfirmed';
  END IF;

  RETURN NULL;
END;
$$;

-- Mantida por compatibilidade com a primeira versão desta migration: motivo por origem.
CREATE OR REPLACE FUNCTION public.hub_recebe_tap_source_blocked(
  p_clinic_id uuid,
  p_source_type text,
  p_source_id uuid
) RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT public.hub_recebe_intent_block_reason(i.clinic_id, i.id)
  FROM public.hub_payment_intents i
  WHERE i.clinic_id = p_clinic_id
    AND i.source_type = p_source_type
    AND i.source_id = p_source_id
    AND public.hub_recebe_intent_block_reason(i.clinic_id, i.id) IS NOT NULL
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.hub_recebe_guard_intent_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_receivables uuid[];
  v_keys text[];
  v_reason text;
  v_other RECORD;
  v_active boolean;
BEGIN
  v_active := NEW.status IN ('draft', 'open', 'creating', 'creation_unknown');
  IF TG_OP = 'UPDATE' THEN
    v_active := v_active AND OLD.status NOT IN ('draft', 'open', 'creating', 'creation_unknown');
  END IF;
  IF NOT v_active THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(array_agg(r), ARRAY[]::uuid[])
    INTO v_receivables
  FROM public.hub_recebe_intent_receivables(
    NEW.clinic_id, NEW.id, NEW.source_type, NEW.source_id, NEW.items_snapshot
  ) AS r;

  SELECT array_agg(k)
    INTO v_keys
  FROM (
    SELECT 'hub_recebe_source:' || NEW.clinic_id::text || ':' || NEW.source_type || ':' || NEW.source_id::text AS k
    UNION
    SELECT 'hub_recebe_receivable:' || NEW.clinic_id::text || ':' || r::text
    FROM unnest(v_receivables) AS r
  ) keys;
  PERFORM public.hub_recebe_lock_keys(v_keys);

  -- Baixa manual confirmada antes desta cobrança deixa o recebível quitado.
  IF EXISTS (
    SELECT 1
    FROM public.hub_receivables r
    WHERE r.clinic_id = NEW.clinic_id
      AND r.id = ANY (v_receivables)
      AND r.status IN ('paid', 'cancelled', 'refunded')
  ) THEN
    RAISE EXCEPTION 'Nova cobrança bloqueada: recebível já quitado ou encerrado'
      USING ERRCODE = 'P0001', HINT = 'RECEBE_RECEIVABLE_CLOSED';
  END IF;

  FOR v_other IN
    SELECT DISTINCT i.id, i.channel, i.status, i.source_type, i.source_id
    FROM public.hub_payment_intents i
    WHERE i.clinic_id = NEW.clinic_id
      AND i.id <> NEW.id
      AND (
        (i.source_type = NEW.source_type AND i.source_id = NEW.source_id)
        OR EXISTS (
          SELECT 1
          FROM public.hub_recebe_intent_receivables(i.clinic_id, i.id, i.source_type, i.source_id, i.items_snapshot) AS r
          WHERE r = ANY (v_receivables)
        )
      )
  LOOP
    v_reason := public.hub_recebe_intent_block_reason(NEW.clinic_id, v_other.id);
    IF v_reason IS NOT NULL THEN
      RAISE EXCEPTION 'Nova cobrança bloqueada: %', v_reason
        USING ERRCODE = 'P0001', HINT = 'RECEBE_PAYMENT_UNRESOLVED';
    END IF;

    -- Cobrança em andamento em outra origem que compartilha recebível, quando o InfiniteTap participa.
    IF v_other.status IN ('open', 'creating', 'creation_unknown')
       AND NOT (v_other.source_type = NEW.source_type AND v_other.source_id = NEW.source_id)
       AND (v_other.channel = 'infinite_tap' OR NEW.channel = 'infinite_tap')
    THEN
      RAISE EXCEPTION 'Nova cobrança bloqueada: há cobrança em andamento sobre o mesmo recebível'
        USING ERRCODE = 'P0001', HINT = 'RECEBE_CHARGE_OPEN';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_hub_payment_intents_tap_guard ON public.hub_payment_intents;
CREATE TRIGGER trg_hub_payment_intents_tap_guard
  BEFORE INSERT OR UPDATE OF status ON public.hub_payment_intents
  FOR EACH ROW
  EXECUTE FUNCTION public.hub_recebe_guard_intent_insert();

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
  IF COALESCE(NEW.status, 'posted') <> 'posted' OR NEW.receivable_id IS NULL THEN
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
    SELECT i.id, i.channel, i.status
    FROM public.hub_payment_intents i
    WHERE i.clinic_id = NEW.clinic_id
      AND i.id IN (SELECT public.hub_recebe_receivable_intents(NEW.clinic_id, NEW.receivable_id))
  LOOP
    -- Link aberto continua seguindo o fluxo existente, que o substitui na baixa da comanda.
    IF v_intent.channel = 'infinite_tap'
       AND v_intent.status IN ('open', 'creating', 'creation_unknown')
    THEN
      RAISE EXCEPTION 'Baixa manual bloqueada: há cobrança por aproximação em andamento'
        USING ERRCODE = 'P0001', HINT = 'RECEBE_TAP_OPEN';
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
  BEFORE INSERT ON public.hub_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.hub_recebe_guard_manual_payment();

REVOKE ALL ON FUNCTION public.hub_recebe_allocation_idempotency(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hub_recebe_lock_keys(text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hub_recebe_intent_receivables(uuid, uuid, text, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hub_recebe_receivable_intents(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hub_recebe_intent_block_reason(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hub_recebe_tap_source_blocked(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hub_recebe_guard_intent_insert() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hub_recebe_guard_manual_payment() FROM PUBLIC;

NOTIFY pgrst, 'reload schema';
