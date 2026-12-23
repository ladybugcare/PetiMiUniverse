-- PetMi Recebe A2 — states OAuth de uso único e lease de renovação.
-- Não aplicar em staging ou produção sem autorização.
-- Pré-requisitos: 203, 230.
-- Não altera dados InfinitePay. Não cria cobrança.
-- A tabela nasce com RLS e grants restritos. Não depende da 232 para isso.
--
-- Rollback:
--   DROP TABLE IF EXISTS public.hub_recebe_mp_oauth_states;
--   ALTER TABLE public.hub_tutor_payment_provider_configs
--     DROP COLUMN IF EXISTS refresh_lease_until,
--     DROP COLUMN IF EXISTS refresh_lease_owner;

CREATE TABLE IF NOT EXISTS public.hub_recebe_mp_oauth_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_hash text NOT NULL,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  unit_id uuid REFERENCES public.units(id) ON DELETE SET NULL,
  actor_user_id uuid NOT NULL,
  environment text NOT NULL,
  redirect_uri text NOT NULL,
  verifier_crypto_version text NOT NULL DEFAULT 'v1_aes_256_gcm_envelope',
  verifier_kek_key_id text NOT NULL,
  verifier_nonce_b64 text NOT NULL,
  verifier_auth_tag_b64 text NOT NULL,
  verifier_ciphertext_b64 text NOT NULL,
  verifier_aad text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_recebe_mp_oauth_states_hash_unique UNIQUE (state_hash)
);

CREATE INDEX IF NOT EXISTS idx_hub_recebe_mp_oauth_states_clinic
  ON public.hub_recebe_mp_oauth_states (clinic_id, created_at DESC);

ALTER TABLE public.hub_recebe_mp_oauth_states ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.hub_recebe_mp_oauth_states FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.hub_recebe_mp_oauth_states FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.hub_recebe_mp_oauth_states FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON TABLE public.hub_recebe_mp_oauth_states TO service_role;
  END IF;
END $$;

COMMENT ON TABLE public.hub_recebe_mp_oauth_states IS
  'State OAuth do Recebe Mercado Pago. Guarda somente hash do state e verifier cifrado. Uso único. Acesso somente service_role/backend.';

ALTER TABLE public.hub_tutor_payment_provider_configs
  ADD COLUMN IF NOT EXISTS refresh_lease_until timestamptz;
ALTER TABLE public.hub_tutor_payment_provider_configs
  ADD COLUMN IF NOT EXISTS refresh_lease_owner text;

NOTIFY pgrst, 'reload schema';
