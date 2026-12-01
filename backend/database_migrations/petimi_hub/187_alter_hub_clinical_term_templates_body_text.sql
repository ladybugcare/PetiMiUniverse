-- PetMi Hub — termos clínicos por texto + documentos emitidos (PDF gerado).
-- Pré-requisitos: 168_create_hub_clinical_term_templates.sql, hub_pets, hub_encounters, hub_staff_members.

-- 1) Modelos: corpo em texto; arquivo PDF legado torna-se opcional.
ALTER TABLE public.hub_clinical_term_templates
  ADD COLUMN IF NOT EXISTS body_text text;

ALTER TABLE public.hub_clinical_term_templates
  ALTER COLUMN file_name DROP NOT NULL;

ALTER TABLE public.hub_clinical_term_templates
  ALTER COLUMN storage_path DROP NOT NULL;

ALTER TABLE public.hub_clinical_term_templates
  DROP CONSTRAINT IF EXISTS hub_clinical_term_templates_file_name_chk;

ALTER TABLE public.hub_clinical_term_templates
  ADD CONSTRAINT hub_clinical_term_templates_file_name_chk
  CHECK (file_name IS NULL OR char_length(btrim(file_name)) BETWEEN 1 AND 255);

ALTER TABLE public.hub_clinical_term_templates
  DROP CONSTRAINT IF EXISTS hub_clinical_term_templates_body_text_chk;

ALTER TABLE public.hub_clinical_term_templates
  ADD CONSTRAINT hub_clinical_term_templates_body_text_chk
  CHECK (body_text IS NULL OR char_length(body_text) BETWEEN 1 AND 20000);

COMMENT ON TABLE public.hub_clinical_term_templates IS
  'Modelos de termos clínicos por clínica — texto editável no Hub; PDF gerado na emissão (pet/tutor + carimbo). Upload PDF legado opcional.';
COMMENT ON COLUMN public.hub_clinical_term_templates.body_text IS
  'Corpo do termo (texto simples). Obrigatório para emissão de PDF preenchido.';
COMMENT ON COLUMN public.hub_clinical_term_templates.storage_path IS
  'URL pública do PDF legado (upload antigo), se houver. Novos modelos usam body_text.';

-- 2) Documentos emitidos (snapshot imutável; sem link público nesta fatia).
CREATE TABLE IF NOT EXISTS public.hub_clinical_term_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  template_id uuid NOT NULL REFERENCES public.hub_clinical_term_templates(id) ON DELETE RESTRICT,
  pet_id uuid NOT NULL REFERENCES public.hub_pets(id) ON DELETE CASCADE,
  hub_encounter_id uuid REFERENCES public.hub_encounters(id) ON DELETE SET NULL,
  version_no int NOT NULL DEFAULT 1,
  issued_by uuid REFERENCES public.hub_staff_members(id) ON DELETE SET NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  document_status text NOT NULL DEFAULT 'valid'
    CHECK (document_status IN ('valid', 'revoked')),
  content_hash text NOT NULL,
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES public.hub_staff_members(id) ON DELETE SET NULL,
  revoke_reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.hub_clinical_term_documents IS
  'Emissões de termo clínico — snapshot imutável (pet/tutor/vet/texto) para PDF gerado.';

CREATE INDEX IF NOT EXISTS idx_hub_clinical_term_docs_pet
  ON public.hub_clinical_term_documents (clinic_id, pet_id, issued_at DESC);

CREATE INDEX IF NOT EXISTS idx_hub_clinical_term_docs_template
  ON public.hub_clinical_term_documents (template_id, pet_id, version_no DESC);

CREATE INDEX IF NOT EXISTS idx_hub_clinical_term_docs_encounter
  ON public.hub_clinical_term_documents (hub_encounter_id, issued_at DESC)
  WHERE hub_encounter_id IS NOT NULL;

DROP TRIGGER IF EXISTS set_hub_clinical_term_documents_updated_at ON public.hub_clinical_term_documents;
CREATE TRIGGER set_hub_clinical_term_documents_updated_at
  BEFORE UPDATE ON public.hub_clinical_term_documents
  FOR EACH ROW
  EXECUTE FUNCTION moddatetime(updated_at);

CREATE TABLE IF NOT EXISTS public.hub_clinical_term_document_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES public.hub_clinical_term_documents(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (
    event_type IN ('created', 'viewed', 'pdf_downloaded', 'revoked')
  ),
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_ip text,
  actor_user_agent text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hub_clinical_term_doc_events_doc
  ON public.hub_clinical_term_document_events (document_id, created_at DESC);

NOTIFY pgrst, 'reload schema';
