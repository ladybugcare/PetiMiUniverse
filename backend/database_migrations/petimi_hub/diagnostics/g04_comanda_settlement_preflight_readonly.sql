-- PetMi Hub — Pré-voo somente leitura (G-04 Settle / migration 205)
--
-- REGRAS:
--   1. EXCLUSIVAMENTE SOMENTE LEITURA (BEGIN … ROLLBACK).
--   2. NÃO corrige dados. Use os resultados para triagem manual.
--   3. Rodar ANTES de aplicar 205 em ambientes com dados reais.

BEGIN TRANSACTION READ ONLY;

-- ============================================================================
-- D1. Duplicatas que impedem UNIQUE de saldos de pacote por comanda
--     (clinic_id, comanda_id, package_id, COALESCE(pet_id, zero-uuid))
--     WHERE comanda_id IS NOT NULL AND status IS DISTINCT FROM 'voided'
-- ============================================================================
SELECT
  'D1_PACKAGE_BALANCE_DUPLICATES' AS check_code,
  clinic_id,
  comanda_id,
  package_id,
  COALESCE(pet_id, '00000000-0000-0000-0000-000000000000'::uuid) AS pet_key,
  COUNT(*) AS row_count,
  array_agg(id ORDER BY created_at) AS balance_ids
FROM public.hub_customer_package_balances
WHERE comanda_id IS NOT NULL
  AND status IS DISTINCT FROM 'voided'
GROUP BY clinic_id, comanda_id, package_id, COALESCE(pet_id, '00000000-0000-0000-0000-000000000000'::uuid)
HAVING COUNT(*) > 1
ORDER BY row_count DESC
LIMIT 200;

-- ============================================================================
-- D2. Linhas de recebível que perderam vínculo com item da comanda
--     (comanda_item_id IS NULL mas covers_comanda_item / descrição sugere cobertura)
-- ============================================================================
SELECT
  'D2_RECEIVABLE_LINE_ORPHAN_COMANDA_ITEM' AS check_code,
  rl.clinic_id,
  rl.receivable_id,
  rl.id AS receivable_line_id,
  rl.comanda_id,
  rl.comanda_item_id,
  rl.covers_comanda_item,
  rl.description,
  rl.line_total,
  r.status AS receivable_status
FROM public.hub_receivable_lines rl
JOIN public.hub_receivables r ON r.id = rl.receivable_id
WHERE rl.comanda_id IS NOT NULL
  AND rl.comanda_item_id IS NULL
  AND COALESCE(rl.covers_comanda_item, false) = true
ORDER BY rl.created_at DESC NULLS LAST
LIMIT 200;

-- ============================================================================
-- D3. comanda_item_id aponta para item inexistente (FK quebrada / SET NULL histórico)
-- ============================================================================
SELECT
  'D3_RECEIVABLE_LINE_DANGLING_ITEM_ID' AS check_code,
  rl.clinic_id,
  rl.receivable_id,
  rl.id AS receivable_line_id,
  rl.comanda_id,
  rl.comanda_item_id,
  rl.description,
  rl.line_total
FROM public.hub_receivable_lines rl
WHERE rl.comanda_item_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.hub_comanda_items ci WHERE ci.id = rl.comanda_item_id
  )
ORDER BY rl.created_at DESC NULLS LAST
LIMIT 200;

-- ============================================================================
-- D4. Itens de comanda aberta cobertos por mais de um recebível ativo (viola cobertura única)
-- ============================================================================
SELECT
  'D4_COMANDA_ITEM_MULTI_COVER' AS check_code,
  rl.clinic_id,
  rl.comanda_id,
  rl.comanda_item_id,
  COUNT(DISTINCT rl.receivable_id) AS receivable_count,
  array_agg(DISTINCT rl.receivable_id) AS receivable_ids
FROM public.hub_receivable_lines rl
JOIN public.hub_receivables r ON r.id = rl.receivable_id
WHERE rl.comanda_item_id IS NOT NULL
  AND COALESCE(rl.covers_comanda_item, true) = true
  AND r.status NOT IN ('cancelled', 'refunded')
GROUP BY rl.clinic_id, rl.comanda_id, rl.comanda_item_id
HAVING COUNT(DISTINCT rl.receivable_id) > 1
LIMIT 200;

-- ============================================================================
-- D5. Intents Recebe abertos com saldos já quitados (candidatos a stale / supersede)
-- ============================================================================
SELECT
  'D5_STALE_OPEN_PAYMENT_INTENT' AS check_code,
  i.clinic_id,
  i.id AS intent_id,
  i.source_type,
  i.source_id,
  i.status,
  i.amount_cents,
  i.valid_until,
  i.checkout_url IS NOT NULL AS has_checkout_url
FROM public.hub_payment_intents i
WHERE i.status IN ('open', 'creating', 'creation_unknown')
ORDER BY i.created_at DESC
LIMIT 200;

ROLLBACK;
