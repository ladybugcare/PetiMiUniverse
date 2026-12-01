-- PetMi Hub — termos emitidos: observação, vínculos e comprovante assinado.
-- Pré-requisito: 187 (documentos) + 025j/025q (anexos).

-- 1) Colunas no documento emitido
ALTER TABLE public.hub_clinical_term_documents
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS hub_case_id uuid REFERENCES public.hub_clinical_cases(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS hub_surgery_id uuid REFERENCES public.hub_surgeries(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS hub_hospitalization_id uuid REFERENCES public.hub_hospitalizations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS signed_attachment_id uuid;

COMMENT ON COLUMN public.hub_clinical_term_documents.notes IS
  'Observação do veterinário na emissão (Hub only — não entra no PDF).';
COMMENT ON COLUMN public.hub_clinical_term_documents.hub_case_id IS
  'Caso clínico vinculado na emissão (opcional).';
COMMENT ON COLUMN public.hub_clinical_term_documents.hub_surgery_id IS
  'Cirurgia vinculada na emissão (opcional).';
COMMENT ON COLUMN public.hub_clinical_term_documents.hub_hospitalization_id IS
  'Internação vinculada na emissão (opcional).';
COMMENT ON COLUMN public.hub_clinical_term_documents.signed_attachment_id IS
  'Anexo do PDF/imagem assinado pelo responsável (comprovante).';

CREATE INDEX IF NOT EXISTS idx_hub_clinical_term_docs_case
  ON public.hub_clinical_term_documents (hub_case_id, issued_at DESC)
  WHERE hub_case_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hub_clinical_term_docs_surgery
  ON public.hub_clinical_term_documents (hub_surgery_id, issued_at DESC)
  WHERE hub_surgery_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hub_clinical_term_docs_hosp
  ON public.hub_clinical_term_documents (hub_hospitalization_id, issued_at DESC)
  WHERE hub_hospitalization_id IS NOT NULL;

-- 2) Anexo → documento de termo (espelho de hub_exam_id)
ALTER TABLE public.hub_clinical_attachments
  ADD COLUMN IF NOT EXISTS clinical_term_document_id uuid
    REFERENCES public.hub_clinical_term_documents(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.hub_clinical_attachments.clinical_term_document_id IS
  'Documento de termo ao qual este anexo (comprovante assinado) pertence. NULL = anexo genérico.';

CREATE INDEX IF NOT EXISTS idx_hub_clinical_attachments_term_doc
  ON public.hub_clinical_attachments (clinical_term_document_id, uploaded_at DESC)
  WHERE clinical_term_document_id IS NOT NULL AND deleted_at IS NULL;

-- FK do signed_attachment_id depois da coluna no attachments existir
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'hub_clinical_term_documents_signed_attachment_id_fkey'
  ) THEN
    ALTER TABLE public.hub_clinical_term_documents
      ADD CONSTRAINT hub_clinical_term_documents_signed_attachment_id_fkey
      FOREIGN KEY (signed_attachment_id)
      REFERENCES public.hub_clinical_attachments(id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- 3) Evento de upload do comprovante
ALTER TABLE public.hub_clinical_term_document_events
  DROP CONSTRAINT IF EXISTS hub_clinical_term_document_events_event_type_check;

ALTER TABLE public.hub_clinical_term_document_events
  ADD CONSTRAINT hub_clinical_term_document_events_event_type_check
  CHECK (event_type IN ('created', 'viewed', 'pdf_downloaded', 'revoked', 'signed_uploaded'));

NOTIFY pgrst, 'reload schema';
