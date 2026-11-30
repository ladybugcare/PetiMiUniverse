-- Tipo do medicamento na receita: uso veterinário (padrão) ou humano.
-- Pré-requisito: `058_alter_hub_prescription_items_mvp_fields.sql`.

ALTER TABLE public.hub_prescription_items
  ADD COLUMN IF NOT EXISTS medication_kind text NOT NULL DEFAULT 'veterinary'
    CHECK (medication_kind IN ('veterinary', 'human'));

COMMENT ON COLUMN public.hub_prescription_items.medication_kind IS
  'veterinary = medicamento de uso veterinário (padrão); human = medicamento de uso humano prescrito pelo veterinário.';

NOTIFY pgrst, 'reload schema';
