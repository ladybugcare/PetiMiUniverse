-- PetMi Recebe A1 — aceita Mercado Pago nas constraints de provedor.
-- Não aplicar em staging ou produção sem autorização.
-- Pré-requisitos: 203, 223.
-- Compatível com dados existentes: todas as linhas atuais permanecem infinitepay.
-- Compatível com a aplicação anterior: ela continua gravando somente infinitepay.
-- Não cria conexão, token, intent nem cobrança Mercado Pago.
--
-- Rollback (somente se não houver linha mercadopago):
--   recriar os CHECK com provider IN ('infinitepay').

DO $$
DECLARE
  r record;
  tbl text;
  constraint_name text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'hub_tutor_payment_provider_configs',
    'hub_payment_intents',
    'hub_payment_provider_transactions',
    'hub_payment_webhook_inbox'
  ]
  LOOP
    IF to_regclass('public.' || tbl) IS NULL THEN
      CONTINUE;
    END IF;

    FOR r IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = ('public.' || tbl)::regclass
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) ILIKE '%provider%'
        AND pg_get_constraintdef(c.oid) ILIKE '%infinitepay%'
    LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', tbl, r.conname);
    END LOOP;

    constraint_name := CASE tbl
      WHEN 'hub_tutor_payment_provider_configs' THEN 'hub_tutor_pay_cfg_provider_check'
      WHEN 'hub_payment_intents' THEN 'hub_payment_intents_provider_check'
      WHEN 'hub_payment_provider_transactions' THEN 'hub_payment_provider_transactions_provider_check'
      ELSE 'hub_payment_webhook_inbox_provider_check'
    END;

    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', tbl, constraint_name);
    EXECUTE format(
      'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (provider IN (''infinitepay'', ''mercadopago''))',
      tbl,
      constraint_name
    );
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('public.hub_payment_intents') IS NOT NULL THEN
    COMMENT ON CONSTRAINT hub_payment_intents_provider_check ON public.hub_payment_intents IS
      'A1: InfinitePay e Mercado Pago. Mercado Pago permanece desligado na aplicação até fases posteriores.';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
