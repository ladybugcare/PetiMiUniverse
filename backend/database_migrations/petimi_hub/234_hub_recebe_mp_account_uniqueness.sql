-- PetMi Recebe A3 — unicidade operacional da conta Mercado Pago.
-- Não aplicar em staging ou produção sem autorização.
-- Pré-requisitos: 227, 232, 233.
-- Compatível com o backend A2 publicado: a aplicação antiga ainda não grava
-- conexão Mercado Pago. O índice só restringe linhas mercadopago com mp_user_id.
-- Não apaga intents, transações nem histórico financeiro.
--
-- Avaliação: índice único parcial só por lista de status não é suficiente.
-- authorization_in_progress e not_connected podem conservar mp_user_id durante
-- reconexão ou falha de callback. O predicado ocupa a conta enquanto houver
-- mp_user_id e connection_status for distinto de disconnected.
--
-- Rollback:
--   DROP INDEX IF EXISTS public.uniq_hub_recebe_mp_user_occupying;
--   restaurar a função hub_recebe_mp_rotate_oauth_credentials da 233.

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_recebe_mp_user_occupying
  ON public.hub_tutor_payment_provider_configs ((NULLIF(btrim(public_config->>'mp_user_id'), '')))
  WHERE provider = 'mercadopago'
    AND unit_id IS NULL
    AND connection_status IS DISTINCT FROM 'disconnected'
    AND NULLIF(btrim(public_config->>'mp_user_id'), '') IS NOT NULL;

COMMENT ON INDEX public.uniq_hub_recebe_mp_user_occupying IS
  'A3: uma conta Mercado Pago ocupa no máximo um estabelecimento independente. Unidades do mesmo estabelecimento compartilham a conexão com unit_id nulo. disconnected libera o vínculo.';

CREATE OR REPLACE FUNCTION public.hub_recebe_mp_rotate_oauth_credentials(
  p_clinic_id uuid,
  p_config_id uuid,
  p_new_version_id uuid,
  p_expected_version_id uuid,
  p_expected_epoch integer,
  p_lease_owner text,
  p_require_lease boolean,
  p_public_config jsonb,
  p_connection_status text,
  p_actor_user_id uuid,
  p_access_crypto_version text,
  p_access_kek_key_id text,
  p_access_nonce_b64 text,
  p_access_auth_tag_b64 text,
  p_access_ciphertext_b64 text,
  p_access_aad text,
  p_refresh_crypto_version text,
  p_refresh_kek_key_id text,
  p_refresh_nonce_b64 text,
  p_refresh_auth_tag_b64 text,
  p_refresh_ciphertext_b64 text,
  p_refresh_aad text,
  p_now timestamptz DEFAULT now()
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg public.hub_tutor_payment_provider_configs%ROWTYPE;
  v_version_id uuid;
  v_version_number integer;
  v_mp_user_id text;
BEGIN
  IF p_new_version_id IS NULL
     OR p_access_ciphertext_b64 IS NULL
     OR p_refresh_ciphertext_b64 IS NULL
     OR p_access_aad IS NULL
     OR p_refresh_aad IS NULL THEN
    RAISE EXCEPTION 'RPC OAuth recusa persistência sem blobs cifrados'
      USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_RPC_CIPHERTEXT_REQUIRED';
  END IF;

  IF p_access_aad NOT LIKE '%oauth_access_token%'
     OR p_refresh_aad NOT LIKE '%oauth_refresh_token%'
     OR position(lower(p_new_version_id::text) in lower(p_access_aad)) = 0
     OR position(lower(p_new_version_id::text) in lower(p_refresh_aad)) = 0 THEN
    RAISE EXCEPTION 'RPC OAuth recusa AAD incompatível com a versão cifrada'
      USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_RPC_AAD_INVALID';
  END IF;

  SELECT * INTO v_cfg
  FROM public.hub_tutor_payment_provider_configs
  WHERE id = p_config_id
    AND clinic_id = p_clinic_id
    AND provider = 'mercadopago'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Configuração Mercado Pago não encontrada'
      USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_NOT_CONNECTED';
  END IF;

  IF v_cfg.connection_epoch IS DISTINCT FROM p_expected_epoch THEN
    RAISE EXCEPTION 'Escritor obsoleto da conexão Mercado Pago'
      USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_STALE_WRITER';
  END IF;

  IF v_cfg.current_version_id IS DISTINCT FROM p_expected_version_id THEN
    RAISE EXCEPTION 'Versão esperada da conexão Mercado Pago divergiu'
      USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_STALE_WRITER';
  END IF;

  IF v_cfg.connection_status IN ('disconnected', 'revoked') THEN
    RAISE EXCEPTION 'Conexão Mercado Pago não aceita persistência neste estado'
      USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_STATUS_BLOCKED';
  END IF;

  IF p_require_lease THEN
    IF v_cfg.refresh_lease_owner IS DISTINCT FROM p_lease_owner
       OR v_cfg.refresh_lease_until IS NULL
       OR v_cfg.refresh_lease_until <= p_now THEN
      RAISE EXCEPTION 'Lease de renovação ausente ou expirado'
        USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_LEASE_EXPIRED';
    END IF;
  END IF;

  v_mp_user_id := NULLIF(btrim(COALESCE(p_public_config->>'mp_user_id', '')), '');
  IF v_mp_user_id IS NOT NULL AND p_connection_status IS DISTINCT FROM 'disconnected' THEN
    PERFORM pg_advisory_xact_lock(hashtext('hub_recebe_mp_user:' || v_mp_user_id));
    IF EXISTS (
      SELECT 1
      FROM public.hub_tutor_payment_provider_configs cfg
      WHERE cfg.provider = 'mercadopago'
        AND cfg.unit_id IS NULL
        AND cfg.clinic_id IS DISTINCT FROM p_clinic_id
        AND cfg.connection_status IS DISTINCT FROM 'disconnected'
        AND NULLIF(btrim(cfg.public_config->>'mp_user_id'), '') = v_mp_user_id
    ) THEN
      RAISE EXCEPTION 'Esta conta Mercado Pago já está vinculada a outro estabelecimento no PetMi.'
        USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_ACCOUNT_IN_USE';
    END IF;
  END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1
    INTO v_version_number
  FROM public.hub_tutor_payment_provider_config_versions
  WHERE config_id = p_config_id;

  INSERT INTO public.hub_tutor_payment_provider_config_versions (
    id, config_id, clinic_id, version_number, provider, public_config, created_by_user_id
  ) VALUES (
    p_new_version_id, p_config_id, p_clinic_id, v_version_number, 'mercadopago', COALESCE(p_public_config, '{}'::jsonb), p_actor_user_id
  )
  RETURNING id INTO v_version_id;

  INSERT INTO public.hub_tutor_payment_provider_secrets (
    config_version_id, clinic_id, purpose, crypto_version, kek_key_id,
    nonce_b64, auth_tag_b64, ciphertext_b64, aad
  ) VALUES
    (
      v_version_id, p_clinic_id, 'oauth_access_token', p_access_crypto_version, p_access_kek_key_id,
      p_access_nonce_b64, p_access_auth_tag_b64, p_access_ciphertext_b64, p_access_aad
    ),
    (
      v_version_id, p_clinic_id, 'oauth_refresh_token', p_refresh_crypto_version, p_refresh_kek_key_id,
      p_refresh_nonce_b64, p_refresh_auth_tag_b64, p_refresh_ciphertext_b64, p_refresh_aad
    );

  BEGIN
    UPDATE public.hub_tutor_payment_provider_configs
    SET
      current_version_id = v_version_id,
      public_config = COALESCE(p_public_config, '{}'::jsonb),
      connection_status = p_connection_status,
      status = CASE
        WHEN p_connection_status IN ('connected', 'renewal_required', 'charges_disabled') THEN 'ready'
        WHEN p_connection_status IN ('reconnect_required', 'revoked', 'verification_required') THEN 'error'
        WHEN p_connection_status = 'disconnected' THEN 'disabled'
        ELSE 'incomplete'
      END,
      connection_epoch = COALESCE(v_cfg.connection_epoch, 0) + 1,
      refresh_lease_until = NULL,
      refresh_lease_owner = NULL,
      verification_required = (p_connection_status = 'verification_required'),
      updated_at = p_now
    WHERE id = p_config_id
      AND clinic_id = p_clinic_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Esta conta Mercado Pago já está vinculada a outro estabelecimento no PetMi.'
      USING ERRCODE = 'P0001', HINT = 'RECEBE_MP_ACCOUNT_IN_USE';
  END;

  DELETE FROM public.hub_tutor_payment_provider_secrets s
  USING public.hub_tutor_payment_provider_config_versions v
  WHERE s.config_version_id = v.id
    AND v.config_id = p_config_id
    AND s.clinic_id = p_clinic_id
    AND s.purpose IN ('oauth_access_token', 'oauth_refresh_token')
    AND s.config_version_id <> v_version_id;

  RETURN v_version_id;
END;
$$;

COMMENT ON FUNCTION public.hub_recebe_mp_rotate_oauth_credentials IS
  'A3: persiste versão OAuth de forma atômica e recusa mp_user_id já ocupado por outro estabelecimento. Só service_role.';

REVOKE ALL ON FUNCTION public.hub_recebe_mp_rotate_oauth_credentials(
  uuid, uuid, uuid, uuid, integer, text, boolean, jsonb, text, uuid,
  text, text, text, text, text, text,
  text, text, text, text, text, text,
  timestamptz
) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.hub_recebe_mp_rotate_oauth_credentials(
      uuid, uuid, uuid, uuid, integer, text, boolean, jsonb, text, uuid,
      text, text, text, text, text, text,
      text, text, text, text, text, text,
      timestamptz
    ) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.hub_recebe_mp_rotate_oauth_credentials(
      uuid, uuid, uuid, uuid, integer, text, boolean, jsonb, text, uuid,
      text, text, text, text, text, text,
      text, text, text, text, text, text,
      timestamptz
    ) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.hub_recebe_mp_rotate_oauth_credentials(
      uuid, uuid, uuid, uuid, integer, text, boolean, jsonb, text, uuid,
      text, text, text, text, text, text,
      text, text, text, text, text, text,
      timestamptz
    ) TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
