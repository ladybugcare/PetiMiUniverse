-- PetMi Hub — Vermifugação clínica (estoque + cobrança pelo sale_amount, espelho de vacina).
-- Pré-requisitos: 008_create_hub_inventory.sql, 024a_create_hub_clinical_cases.sql, 025b encounters.

CREATE TABLE IF NOT EXISTS public.hub_deworming_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  pet_id uuid NOT NULL REFERENCES public.hub_pets(id) ON DELETE CASCADE,
  hub_encounter_id uuid REFERENCES public.hub_encounters(id) ON DELETE SET NULL,
  hub_case_id uuid REFERENCES public.hub_clinical_cases(id) ON DELETE SET NULL,
  product_name text NOT NULL,
  batch_number text,
  administered_at date NOT NULL,
  next_dose_at date,
  hub_staff_member_id uuid REFERENCES public.hub_staff_members(id) ON DELETE SET NULL,
  notes text,
  hub_inventory_item_id uuid REFERENCES public.hub_inventory_items(id) ON DELETE SET NULL,
  hub_inventory_lot_id uuid REFERENCES public.hub_inventory_lots(id) ON DELETE SET NULL,
  expiry_date date,
  price numeric(12, 2),
  stock_movement_id uuid REFERENCES public.hub_stock_movements(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_hub_deworming_records_pet
  ON public.hub_deworming_records (pet_id, administered_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_hub_deworming_records_encounter
  ON public.hub_deworming_records (hub_encounter_id)
  WHERE deleted_at IS NULL AND hub_encounter_id IS NOT NULL;

COMMENT ON TABLE public.hub_deworming_records IS
  'Vermifugação aplicada na clínica: baixa estoque (medication) e cobra sale_amount na comanda.';
COMMENT ON COLUMN public.hub_deworming_records.price IS
  'Snapshot do sale_amount do item no momento da aplicação (mão de obra embutida).';
COMMENT ON COLUMN public.hub_deworming_records.hub_inventory_item_id IS
  'Item de estoque (medication). Obrigatório para baixa e cobrança.';
COMMENT ON COLUMN public.hub_deworming_records.hub_inventory_lot_id IS
  'Lote utilizado. Obrigatório para rastreabilidade da baixa.';
COMMENT ON COLUMN public.hub_deworming_records.stock_movement_id IS
  'Movimentação encounter_out gerada pela aplicação.';

DROP TRIGGER IF EXISTS update_hub_deworming_records_updated_at ON public.hub_deworming_records;
CREATE TRIGGER update_hub_deworming_records_updated_at
  BEFORE UPDATE ON public.hub_deworming_records
  FOR EACH ROW
  EXECUTE FUNCTION moddatetime(updated_at);

NOTIFY pgrst, 'reload schema';
