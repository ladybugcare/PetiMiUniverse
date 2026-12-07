-- =============================================================================
-- 198_create_security_certificate_vault.sql
-- DEV-FISCAL-001 / Fatia 4 (preparação) — RASCUNHO PARA APROVAÇÃO (ADR-F03)
-- STATUS: NÃO APLICAR até aprovação formal de segurança.
-- Upload de certificados A1 REAIS permanece bloqueado em código até ADR-F03 GO.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.security_certificate_vault (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.clinics(id),
  owner_kind text NOT NULL CHECK (owner_kind IN ('fiscal_emitter', 'veterinary_professional')),
  owner_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose IN (
    'fiscal_emission_homolog', 'fiscal_emission_prod', 'vet_document_signature'
  )),
  environment text NOT NULL CHECK (environment IN ('homologation', 'production', 'clinical')),
  secret_type text NOT NULL CHECK (secret_type IN ('pfx', 'pfx_password', 'csc_token')),
  status text NOT NULL DEFAULT 'pending_validation' CHECK (status IN (
    'pending_validation', 'active', 'expiring', 'superseded', 'revoked',
    'expired', 'rejected', 'logically_deleted'
  )),
  subject_cn text,
  masked_document text,
  serial_number text,
  issuer_cn text,
  thumbprint_sha256 text,
  valid_from timestamptz,
  valid_until timestamptz,
  crypto_version text NOT NULL DEFAULT 'v1_aes_256_gcm_envelope',
  kek_key_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_security_cert_active_purpose
  ON public.security_certificate_vault (tenant_id, owner_kind, owner_id, purpose, environment, secret_type)
  WHERE status IN ('pending_validation', 'active', 'expiring');

COMMENT ON TABLE public.security_certificate_vault IS
  'Cofre desacoplado do domínio fiscal (ADR-F03). Metadados públicos apenas; blobs em tabela restrita.';

CREATE TABLE IF NOT EXISTS public.security_certificate_secret_blobs (
  vault_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  nonce_b64 text NOT NULL,
  auth_tag_b64 text NOT NULL,
  ciphertext_b64 text NOT NULL,
  aad text NOT NULL,
  crypto_version text NOT NULL,
  kek_key_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT security_certificate_secret_blobs_vault_fk
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES public.security_certificate_vault (tenant_id, id)
    ON DELETE CASCADE
);

COMMENT ON TABLE public.security_certificate_secret_blobs IS
  'Material cifrado (AES-256-GCM). Nunca expor em views admin, logs ou dumps de diagnóstico.';

CREATE TABLE IF NOT EXISTS public.security_certificate_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  vault_id uuid,
  actor_user_id uuid,
  action text NOT NULL,
  details_sanitized jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- RLS fail-closed. secret_blobs: nenhuma policy mesmo para authenticated;
-- somente service_role/worker de assinatura (via KEK externa) acessa após ADR-F03 GO.
ALTER TABLE public.security_certificate_vault ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_certificate_secret_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_certificate_audit_events ENABLE ROW LEVEL SECURITY;

-- Nota operacional: endpoint de upload de .pfx real permanece desabilitado em código
-- até aprovação ADR-F03. Homologação Ladybug Labs pode usar PFX em path fora do Git
-- (env, como PoC) SEM persistir no vault até este ADR receber GO.
-- Testes usam apenas certificados sintéticos (@petimi/fiscal-engine/vault).
