-- PetMi Connect Fase 2 / P0-B — revisão clínica independente de updated_at.
-- Pré-requisitos: `025b_create_hub_encounters.sql`.
-- Aditiva. Backfill 0 para linhas atuais. O trigger moddatetime continua atualizando updated_at
-- em qualquer update da linha; clinical_revision sobe só quando o documento clínico muda.

ALTER TABLE public.hub_encounters
  ADD COLUMN IF NOT EXISTS clinical_revision bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS clinical_updated_by uuid NULL,
  ADD COLUMN IF NOT EXISTS clinical_updated_source text NULL;

COMMENT ON COLUMN public.hub_encounters.clinical_revision IS
  'Versão do documento clínico. Incrementa só em escrita de anamnese, exame, diagnóstico, queixa ou resumo.';
COMMENT ON COLUMN public.hub_encounters.clinical_updated_by IS
  'Usuário da última escrita clínica.';
COMMENT ON COLUMN public.hub_encounters.clinical_updated_source IS
  'Origem da última escrita clínica: hub_ui, chatgpt ou system.';
