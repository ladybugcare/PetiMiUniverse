-- PetMi Recebe A4 — identificadores da Order do Mercado Pago no intent.
-- Não aplicar em staging ou produção sem autorização.
-- Pré-requisitos: 203, 227.
-- Não cria cobrança, não chama o Mercado Pago e não altera InfinitePay.
--
-- Rollback (somente se não houver linha preenchida):
--   DROP INDEX IF EXISTS uniq_hub_payment_intents_provider_order;
--   ALTER TABLE public.hub_payment_intents
--     DROP COLUMN IF EXISTS provider_order_id,
--     DROP COLUMN IF EXISTS provider_external_reference;

ALTER TABLE public.hub_payment_intents
  ADD COLUMN IF NOT EXISTS provider_order_id text,
  ADD COLUMN IF NOT EXISTS provider_external_reference text;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_payment_intents_provider_order
  ON public.hub_payment_intents (clinic_id, provider, provider_order_id)
  WHERE provider_order_id IS NOT NULL;

COMMENT ON COLUMN public.hub_payment_intents.provider_order_id IS
  'A4: id da Order do Mercado Pago. order_nsu permanece a referência interna do Hub.';

COMMENT ON COLUMN public.hub_payment_intents.provider_external_reference IS
  'A4: external_reference enviada ao Mercado Pago. Coincide com order_nsu nesta fase.';

NOTIFY pgrst, 'reload schema';
