-- PetMi Recebe A5 — cobrança Mercado Pago expirada localmente continua bloqueando.
-- Não aplicar em staging ou produção sem autorização.
-- Pré-requisitos: 203, 225, 228, 236.
-- Não cria cobrança, não chama o Mercado Pago e não altera InfinitePay.
-- Compatível com o backend publicado: só amplia o conjunto de status bloqueantes
-- quando o provedor é mercadopago e o status é expired.
--
-- Rollback:
--   recriar uniq_hub_payment_intents_open_source da migration 203;
--   reaplicar hub_recebe_guard_intent_insert da migration 228.

DROP INDEX IF EXISTS public.uniq_hub_payment_intents_open_source;

CREATE UNIQUE INDEX uniq_hub_payment_intents_open_source
  ON public.hub_payment_intents (clinic_id, source_type, source_id)
  WHERE status IN ('open', 'creating', 'creation_unknown')
     OR (provider = 'mercadopago' AND status = 'expired');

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
  v_active := NEW.status IN ('draft', 'open', 'creating', 'creation_unknown')
    OR (NEW.provider = 'mercadopago' AND NEW.status = 'expired');
  IF TG_OP = 'UPDATE' THEN
    v_active := v_active AND NOT (
      OLD.status IN ('draft', 'open', 'creating', 'creation_unknown')
      OR (OLD.provider = 'mercadopago' AND OLD.status = 'expired')
    );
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
    SELECT DISTINCT i.id, i.channel, i.status, i.source_type, i.source_id, i.provider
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

    IF (
         v_other.status IN ('open', 'creating', 'creation_unknown')
         OR (v_other.provider = 'mercadopago' AND v_other.status = 'expired')
       )
       AND NOT (v_other.source_type = NEW.source_type AND v_other.source_id = NEW.source_id)
    THEN
      RAISE EXCEPTION 'Nova cobrança bloqueada: há cobrança em andamento sobre o mesmo recebível'
        USING ERRCODE = 'P0001', HINT = 'RECEBE_CHARGE_OPEN';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.hub_recebe_guard_intent_insert() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.hub_recebe_guard_intent_insert() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.hub_recebe_guard_intent_insert() FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.hub_recebe_guard_intent_insert() TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
