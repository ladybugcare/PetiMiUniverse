-- PetMi Recebe A2 — cofre OAuth do Mercado Pago.
-- Não aplicar em staging ou produção sem autorização.
-- Pré-requisitos: 203, 227.
-- Compatível com dados existentes: segredos InfinitePay permanecem purpose = api_key.
-- A aplicação anterior continua lendo um segredo por config_version_id com purpose api_key.
-- O verifier PKCE fica na tabela de states, não neste cofre.
--
-- Rollback (somente se não houver segredo OAuth):
--   restaurar CHECK purpose IN ('api_key') e PRIMARY KEY (config_version_id).

DO $$
DECLARE
  pk_name text;
BEGIN
  IF to_regclass('public.hub_tutor_payment_provider_secrets') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE public.hub_tutor_payment_provider_secrets
    DROP CONSTRAINT IF EXISTS hub_tutor_payment_provider_secrets_purpose_check;

  ALTER TABLE public.hub_tutor_payment_provider_secrets
    ADD CONSTRAINT hub_tutor_payment_provider_secrets_purpose_check
    CHECK (purpose IN (
      'api_key',
      'oauth_access_token',
      'oauth_refresh_token'
    ));

  SELECT c.conname INTO pk_name
  FROM pg_constraint c
  WHERE c.conrelid = 'public.hub_tutor_payment_provider_secrets'::regclass
    AND c.contype = 'p';

  IF pk_name IS NOT NULL THEN
    EXECUTE format(
      'ALTER TABLE public.hub_tutor_payment_provider_secrets DROP CONSTRAINT %I',
      pk_name
    );
  END IF;

  ALTER TABLE public.hub_tutor_payment_provider_secrets
    ADD CONSTRAINT hub_tutor_payment_provider_secrets_pkey
    PRIMARY KEY (config_version_id, purpose);
END $$;

COMMENT ON TABLE public.hub_tutor_payment_provider_secrets IS
  'Credenciais cifradas (AES-GCM). InfinitePay usa api_key. Mercado Pago usa oauth_access_token e oauth_refresh_token. Nunca expor em API, UI ou logs.';

NOTIFY pgrst, 'reload schema';
