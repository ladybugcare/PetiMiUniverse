-- PetMi Hub — Vermifugação: origem do registro (clínica x carteirinha/externo).
-- Espelha hub_vaccination_records.source. Externo: sem baixa de estoque e sem cobrança.
-- Pré-requisito: 190_create_hub_deworming_records.sql.

ALTER TABLE public.hub_deworming_records
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'in_clinic';

ALTER TABLE public.hub_deworming_records
  DROP CONSTRAINT IF EXISTS hub_deworming_records_source_check;

ALTER TABLE public.hub_deworming_records
  ADD CONSTRAINT hub_deworming_records_source_check
  CHECK (source IN ('in_clinic', 'external'));

COMMENT ON COLUMN public.hub_deworming_records.source IS
  'in_clinic = aplicado na clínica (baixa estoque e cobra); external = transcrito da carteirinha (sem estoque/cobrança).';

NOTIFY pgrst, 'reload schema';
