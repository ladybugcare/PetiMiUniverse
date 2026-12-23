-- PetMi Recebe A2 — estados internos da conexão Mercado Pago.
-- Não aplicar em staging ou produção sem autorização.
-- Pré-requisitos: 203, 227, 231.
-- InfinitePay permanece com connection_status nulo.
-- Não apaga intents, transações nem histórico financeiro.
-- Grants da tabela de states já nascem restritos na 231.
--
-- Rollback:
--   ALTER TABLE public.hub_tutor_payment_provider_configs
--     DROP CONSTRAINT IF EXISTS hub_tutor_pay_cfg_connection_status_check,
--     DROP COLUMN IF EXISTS connection_status;

ALTER TABLE public.hub_tutor_payment_provider_configs
  ADD COLUMN IF NOT EXISTS connection_status text;

DO $$
BEGIN
  IF to_regclass('public.hub_tutor_payment_provider_configs') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE public.hub_tutor_payment_provider_configs
    DROP CONSTRAINT IF EXISTS hub_tutor_pay_cfg_connection_status_check;

  ALTER TABLE public.hub_tutor_payment_provider_configs
    ADD CONSTRAINT hub_tutor_pay_cfg_connection_status_check
    CHECK (
      connection_status IS NULL
      OR connection_status IN (
        'not_connected',
        'authorization_in_progress',
        'connected',
        'renewal_required',
        'reconnect_required',
        'charges_disabled',
        'verification_required',
        'revoked',
        'disconnected'
      )
    );
END $$;

COMMENT ON COLUMN public.hub_tutor_payment_provider_configs.connection_status IS
  'Ciclo de vida OAuth do Mercado Pago. charges_disabled impede novas cobranças e preserva credenciais. disconnected é desconexão local definitiva; revoked vem da desautorização no provedor. InfinitePay não usa esta coluna.';

NOTIFY pgrst, 'reload schema';
