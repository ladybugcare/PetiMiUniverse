-- PetMi Hub — comissão por grupo de serviço + source planned_driver (L&T provisório).
-- Pré-requisitos: 160 (alvo serviço|produto), 171 (snapshot commission_*), 175 (basis).

ALTER TABLE public.hub_commission_rules
  ADD COLUMN IF NOT EXISTS service_group text;

ALTER TABLE public.hub_commission_rules
  DROP CONSTRAINT IF EXISTS hub_commission_rules_target_check;

ALTER TABLE public.hub_commission_rules
  ADD CONSTRAINT hub_commission_rules_target_check CHECK (
    (
      hub_service_type_id IS NOT NULL
      AND hub_inventory_item_id IS NULL
      AND service_group IS NULL
    )
    OR (
      hub_service_type_id IS NULL
      AND hub_inventory_item_id IS NOT NULL
      AND service_group IS NULL
    )
    OR (
      hub_service_type_id IS NULL
      AND hub_inventory_item_id IS NULL
      AND service_group IS NOT NULL
    )
  );

ALTER TABLE public.hub_commission_rules
  DROP CONSTRAINT IF EXISTS hub_commission_rules_service_group_check;

ALTER TABLE public.hub_commission_rules
  ADD CONSTRAINT hub_commission_rules_service_group_check CHECK (
    service_group IS NULL
    OR service_group IN (
      'banho_tosa',
      'hotel',
      'creche',
      'clinica',
      'cirurgia',
      'leva_traz',
      'internacao',
      'outros'
    )
  );

CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_commission_rules_clinic_group_active
  ON public.hub_commission_rules (clinic_id, service_group)
  WHERE deleted_at IS NULL AND service_group IS NOT NULL;

COMMENT ON TABLE public.hub_commission_rules IS
  'Comissão por hub_service_type_id OU hub_inventory_item_id OU service_group (exatamente um); cálculo sobre linhas de hub_receivable_lines.';

COMMENT ON COLUMN public.hub_commission_rules.service_group IS
  'Alvo por grupo de serviço (slug). Precedência na apuração: tipo específico > grupo > produto.';

-- Ampliar attribution source: motorista previsto no agendamento L&T (provisório, sobrescrevível).
ALTER TABLE public.hub_receivable_lines
  DROP CONSTRAINT IF EXISTS hub_receivable_lines_commission_staff_source_check;

ALTER TABLE public.hub_receivable_lines
  ADD CONSTRAINT hub_receivable_lines_commission_staff_source_check CHECK (
    commission_staff_source IS NULL
    OR commission_staff_source IN ('service_executor', 'sale_author', 'none', 'planned_driver')
  );

COMMENT ON COLUMN public.hub_receivable_lines.commission_staff_source IS
  'service_executor | sale_author | none | planned_driver (L&T provisório; backfill da rota pode sobrescrever)';

NOTIFY pgrst, 'reload schema';
