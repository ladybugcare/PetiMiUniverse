-- PetMi Connect Fase 2 / P0-C — contextos e rascunhos clínicos do assistente.
-- Pré-requisitos: `183_create_hub_assistant_oauth_and_actions.sql`, `221_hub_encounters_clinical_revision.sql`.
-- Aditiva. Conteúdo clínico fica no rascunho até aprovação humana; o prontuário oficial não muda a cada fala.

CREATE TABLE IF NOT EXISTS public.hub_assistant_clinical_contexts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.hub_assistant_connections(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  clinic_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  encounter_id uuid NOT NULL,
  pet_id uuid NULL,
  clinical_revision bigint NOT NULL DEFAULT 0,
  draft_id uuid NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'expired', 'closed')),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS hub_assistant_clinical_contexts_connection_idx
  ON public.hub_assistant_clinical_contexts (connection_id, status, expires_at);

CREATE TABLE IF NOT EXISTS public.hub_assistant_clinical_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  context_id uuid NOT NULL REFERENCES public.hub_assistant_clinical_contexts(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES public.hub_assistant_connections(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  clinic_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  encounter_id uuid NOT NULL,
  pet_id uuid NULL,
  clinical_revision bigint NOT NULL DEFAULT 0,
  draft_revision bigint NOT NULL DEFAULT 0,
  patch jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'frozen', 'saved', 'expired', 'purged')),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS hub_assistant_clinical_drafts_owner_idx
  ON public.hub_assistant_clinical_drafts (connection_id, user_id, clinic_id, unit_id, status, expires_at);

COMMENT ON TABLE public.hub_assistant_clinical_contexts IS
  'Contexto clínico de uma conversa MCP. Não há último paciente global da conexão.';
COMMENT ON TABLE public.hub_assistant_clinical_drafts IS
  'Rascunho clínico no servidor. TTL sugerido de 12 h; conteúdo purgado após expirar.';

ALTER TABLE public.hub_action_confirmations
  DROP CONSTRAINT IF EXISTS hub_action_confirmations_draft_id_fkey;

ALTER TABLE public.hub_action_confirmations
  ADD CONSTRAINT hub_action_confirmations_draft_id_fkey
  FOREIGN KEY (draft_id) REFERENCES public.hub_assistant_clinical_drafts(id) ON DELETE SET NULL;
