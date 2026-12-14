-- Disponibilidade em «Serviços realizados» independente da taxa de Medicação.
-- Antes: is_encounter_application=true excluía o serviço do picker da consulta.
-- Agora: list_in_encounter_services controla o picker; is_encounter_application controla a Medicação.
-- Executar depois de 106_alter_hub_service_types_encounter_application.sql.

ALTER TABLE public.hub_service_types
  ADD COLUMN IF NOT EXISTS list_in_encounter_services boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.hub_service_types.list_in_encounter_services IS
  'Quando true, o serviço aparece em Serviços realizados (consulta). Independente de is_encounter_application (taxa de Medicação).';

-- Preserva o comportamento antigo: taxas só-Medicação continuam fora do picker.
UPDATE public.hub_service_types
SET list_in_encounter_services = false
WHERE is_encounter_application = true
  AND list_in_encounter_services = true
  AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_hub_service_types_list_in_encounter_services
  ON public.hub_service_types (clinic_id)
  WHERE deleted_at IS NULL AND list_in_encounter_services = true AND active = true;
