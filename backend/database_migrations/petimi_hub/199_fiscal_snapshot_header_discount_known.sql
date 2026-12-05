-- =============================================================================
-- 199_fiscal_snapshot_header_discount_known.sql
-- DEV-FISCAL-001 — diferencia zero canônico vs desconhecido no histórico (G-03)
-- Aplica-se após 197. Development/preprod only nesta autorização.
-- =============================================================================

ALTER TABLE public.fiscal_allocation_snapshots
  ADD COLUMN IF NOT EXISTS header_discount_applied_known boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.fiscal_allocation_snapshots.header_discount_applied_known IS
  'true = header_discount_applied_cents é canônico G-03 (inclusive zero explícito). false = histórico pré-G-03 / desconhecido — não tratar 0 como ausência de desconto.';

COMMENT ON COLUMN public.fiscal_allocation_snapshots.header_discount_applied_cents IS
  'Espelho de hub_receivables.header_discount_applied em centavos quando header_discount_applied_known=true. Se known=false, o valor 0 NÃO significa “sem desconto” — exige revisão.';
