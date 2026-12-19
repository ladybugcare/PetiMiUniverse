-- PetMi Connect Fase 2 / P0-A — confirmação humana, idempotência por payload e índices.
-- Pré-requisitos: `183_create_hub_assistant_oauth_and_actions.sql`.
-- Aditiva. Sem alteração de contrato do Hub.

ALTER TABLE public.hub_action_confirmations
  ADD COLUMN IF NOT EXISTS connection_id uuid NULL REFERENCES public.hub_assistant_connections(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS requires_human_approval boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS human_approved_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS approved_by uuid NULL,
  ADD COLUMN IF NOT EXISTS draft_id uuid NULL,
  ADD COLUMN IF NOT EXISTS expected_revision bigint NULL,
  ADD COLUMN IF NOT EXISTS frozen_patch jsonb NULL;

CREATE INDEX IF NOT EXISTS hub_action_confirmations_connection_idx
  ON public.hub_action_confirmations (connection_id, status);

ALTER TABLE public.hub_action_idempotency_keys
  ADD COLUMN IF NOT EXISTS request_hash text NULL,
  ADD COLUMN IF NOT EXISTS connection_id uuid NULL;

COMMENT ON COLUMN public.hub_action_confirmations.requires_human_approval IS
  'Quando true, o MCP só executa depois da aprovação autenticada no PetMi.';
COMMENT ON COLUMN public.hub_action_idempotency_keys.request_hash IS
  'Hash canônico de conexão + tool + argumentos. Replay com outro payload é recusado.';
