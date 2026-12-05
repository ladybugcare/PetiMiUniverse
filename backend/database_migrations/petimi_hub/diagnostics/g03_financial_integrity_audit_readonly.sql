-- PetMi Hub — Auditoria Diagnóstica Somente Leitura (G-03 Integridade Financeira)
--
-- REGRAS:
--   1. EXCLUSIVAMENTE SOMENTE LEITURA (BEGIN TRANSACTION READ ONLY ... ROLLBACK).
--   2. NENHUM registro histórico é alterado automaticamente.
--   3. Limiar de divergência monetária: >= R$ 0,01 (sinaliza inclusive diferenças de 1 centavo).
--   4. Uso: revisão conjunta Engenharia + Financeiro + Operação para triagem caso a caso.

BEGIN TRANSACTION READ ONLY;

-- ============================================================================
-- D1. Recebíveis com divergência de totais:
--     (a) original_amount <> SUM(hub_receivable_lines.line_total) (>= R$ 0,01)
--     (b) (final_amount + returned_amount) <> net_amount_at_sale (>= R$ 0,01)
-- ============================================================================
WITH line_sums AS (
  SELECT
    receivable_id,
    COUNT(*) AS line_count,
    round(COALESCE(SUM(line_total), 0), 2) AS sum_line_total
  FROM public.hub_receivable_lines
  GROUP BY receivable_id
)
SELECT
  'D1_RECEIVABLE_TOTAL_OR_INVARIANT_MISMATCH' AS check_code,
  r.clinic_id,
  r.id AS receivable_id,
  r.comanda_id,
  r.status,
  r.original_amount,
  COALESCE(ls.sum_line_total, 0) AS sum_line_total,
  round(r.original_amount - COALESCE(ls.sum_line_total, 0), 2) AS original_vs_lines_delta,
  r.net_amount_at_sale,
  r.final_amount,
  COALESCE(r.returned_amount, 0) AS returned_amount,
  CASE
    WHEN r.net_amount_at_sale IS NOT NULL
      THEN round((r.final_amount + COALESCE(r.returned_amount, 0)) - r.net_amount_at_sale, 2)
    ELSE NULL
  END AS net_invariant_delta,
  r.created_at
FROM public.hub_receivables r
LEFT JOIN line_sums ls ON ls.receivable_id = r.id
WHERE r.deleted_at IS NULL
  AND r.status <> 'cancelled'
  AND (
    ABS(round(r.original_amount - COALESCE(ls.sum_line_total, 0), 2)) >= 0.01
    OR (
      r.net_amount_at_sale IS NOT NULL
      AND ABS(round((r.final_amount + COALESCE(r.returned_amount, 0)) - r.net_amount_at_sale, 2)) >= 0.01
    )
  )
ORDER BY r.created_at DESC;

-- ============================================================================
-- D2. Overpay fantasma (net_paid_effective > final_amount >= R$ 0,01)
--     ou recebível cancelled com pagamentos posted ativos
-- ============================================================================
WITH posted AS (
  SELECT receivable_id, round(COALESCE(SUM(amount), 0), 2) AS posted_total
  FROM public.hub_payments
  WHERE status = 'posted'
  GROUP BY receivable_id
),
line_refunds AS (
  SELECT receivable_id, round(COALESCE(SUM(amount), 0), 2) AS line_refund_total
  FROM public.hub_financial_adjustments
  WHERE adjustment_type = 'refund'
    AND payment_id IS NULL
  GROUP BY receivable_id
)
SELECT
  'D2_OVERPAY_OR_CANCELLED_WITH_POSTED' AS check_code,
  r.clinic_id,
  r.id AS receivable_id,
  r.comanda_id,
  r.status,
  r.original_amount,
  r.net_amount_at_sale,
  r.final_amount,
  COALESCE(r.returned_amount, 0) AS returned_amount,
  COALESCE(p.posted_total, 0) AS posted_total,
  COALESCE(lr.line_refund_total, 0) AS line_refund_total,
  round(GREATEST(0, COALESCE(p.posted_total, 0) - COALESCE(lr.line_refund_total, 0)), 2) AS net_paid_effective,
  round(
    GREATEST(0, COALESCE(p.posted_total, 0) - COALESCE(lr.line_refund_total, 0)) - r.final_amount,
    2
  ) AS overpayment_delta,
  r.created_at
FROM public.hub_receivables r
LEFT JOIN posted p ON p.receivable_id = r.id
LEFT JOIN line_refunds lr ON lr.receivable_id = r.id
WHERE r.deleted_at IS NULL
  AND (
    round(GREATEST(0, COALESCE(p.posted_total, 0) - COALESCE(lr.line_refund_total, 0)) - r.final_amount, 2) >= 0.01
    OR (r.status = 'cancelled' AND COALESCE(p.posted_total, 0) >= 0.01)
  )
ORDER BY r.created_at DESC;

-- ============================================================================
-- D3. Reversões indevidas ou duplicadas de estoque em linhas de recebível:
--     - coexistência de hub_receivable_product_restock + hub_receivable_line_removed
--     - hub_receivable_line_removed sem sale_out prévio correspondente
--     - devolução unsellable com adjustment_in de restock/remoção na mesma linha
-- ============================================================================
SELECT
  'D3_STOCK_DUPLICATE_OR_INVALID_REVERSAL' AS check_code,
  sm.clinic_id,
  sm.id AS stock_movement_id,
  sm.item_id,
  sm.lot_id,
  sm.movement_type,
  sm.qty,
  sm.reference_type,
  sm.reference_id,
  sm.notes,
  sm.created_at,
  CASE
    WHEN sm.reference_type = 'hub_receivable_line_removed'
      AND EXISTS (
        SELECT 1 FROM public.hub_stock_movements s2
        WHERE s2.clinic_id = sm.clinic_id
          AND s2.movement_type = 'adjustment_in'
          AND s2.reference_type = 'hub_receivable_product_restock'
          AND s2.reference_id = sm.reference_id
      ) THEN 'DUPLICATE_RESTOCK_AND_REMOVED'
    WHEN sm.reference_type = 'hub_receivable_line_removed'
      AND NOT EXISTS (
        SELECT 1 FROM public.hub_stock_movements s2
        WHERE s2.clinic_id = sm.clinic_id
          AND s2.movement_type = 'sale_out'
          AND s2.reference_id = sm.reference_id
      ) THEN 'REMOVED_WITHOUT_MATCHING_SALE_OUT'
    WHEN EXISTS (
      SELECT 1 FROM public.hub_product_return_events e
      WHERE e.clinic_id = sm.clinic_id
        AND e.receivable_line_id = sm.reference_id
        AND e.condition = 'unsellable'
    ) THEN 'RESTOCK_ON_UNSELLABLE_RETURN'
    ELSE 'REVIEW_REMOVED_LINE_STOCK'
  END AS anomaly_reason
FROM public.hub_stock_movements sm
WHERE sm.movement_type = 'adjustment_in'
  AND sm.reference_type IN ('hub_receivable_line_removed', 'hub_receivable_product_restock')
  AND (
    sm.reference_type = 'hub_receivable_line_removed'
    OR EXISTS (
      SELECT 1 FROM public.hub_product_return_events e
      WHERE e.clinic_id = sm.clinic_id
        AND e.receivable_line_id = sm.reference_id
        AND e.condition = 'unsellable'
    )
  )
ORDER BY sm.created_at DESC;

-- ============================================================================
-- D4. Crédito do tutor:
--     (a) Possíveis créditos duplicados (2x no refund: mesmo clinic/guardian/receivable/amount em janela <= 15s)
--     (b) Saldo líquido de crédito negativo por tutor (<= -R$ 0,01)
-- ============================================================================
WITH dup_pairs AS (
  SELECT
    m1.clinic_id,
    m1.guardian_id,
    m1.receivable_id,
    m1.amount,
    m1.id AS first_movement_id,
    m2.id AS duplicate_movement_id,
    m1.created_at AS first_at,
    m2.created_at AS second_at,
    m1.reason AS first_reason,
    m2.reason AS second_reason
  FROM public.hub_customer_credit_movements m1
  JOIN public.hub_customer_credit_movements m2
    ON m2.clinic_id = m1.clinic_id
   AND m2.guardian_id = m1.guardian_id
   AND m2.direction = 'in'
   AND m1.direction = 'in'
   AND m2.receivable_id IS NOT NULL
   AND m2.receivable_id = m1.receivable_id
   AND ABS(m2.amount - m1.amount) < 0.01
   AND m2.id <> m1.id
   AND m2.created_at >= m1.created_at
   AND m2.created_at <= m1.created_at + interval '15 seconds'
)
SELECT
  'D4A_DUPLICATE_CUSTOMER_CREDIT_IN' AS check_code,
  clinic_id,
  guardian_id,
  receivable_id,
  amount,
  first_movement_id,
  duplicate_movement_id,
  first_at,
  second_at,
  first_reason,
  second_reason
FROM dup_pairs
ORDER BY first_at DESC;

SELECT
  'D4B_NEGATIVE_CUSTOMER_CREDIT_BALANCE' AS check_code,
  clinic_id,
  guardian_id,
  round(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 2) AS net_credit_balance,
  COUNT(*) AS movement_count
FROM public.hub_customer_credit_movements
GROUP BY clinic_id, guardian_id
HAVING round(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 2) <= -0.01
ORDER BY net_credit_balance ASC;

-- ============================================================================
-- D5. Comandas com divergência entre desconto/total de cabeçalho e recebíveis ativos (>= R$ 0,01)
-- ============================================================================
WITH rec_agg AS (
  SELECT
    comanda_id,
    COUNT(*) AS receivable_count,
    round(COALESCE(SUM(original_amount), 0), 2) AS sum_rec_original,
    round(COALESCE(SUM(COALESCE(net_amount_at_sale, final_amount)), 0), 2) AS sum_rec_net
  FROM public.hub_receivables
  WHERE comanda_id IS NOT NULL
    AND deleted_at IS NULL
    AND status <> 'cancelled'
    AND parent_receivable_id IS NULL
  GROUP BY comanda_id
)
SELECT
  'D5_COMANDA_DISCOUNT_VS_RECEIVABLES' AS check_code,
  c.clinic_id,
  c.id AS comanda_id,
  c.origin_type,
  c.status,
  c.subtotal_amount,
  c.discount_amount AS comanda_discount,
  c.total_amount AS comanda_total,
  ra.receivable_count,
  ra.sum_rec_original,
  ra.sum_rec_net,
  round(ra.sum_rec_original - ra.sum_rec_net, 2) AS implied_receivable_discount,
  round(c.discount_amount - (ra.sum_rec_original - ra.sum_rec_net), 2) AS discount_delta,
  c.created_at
FROM public.hub_comandas c
JOIN rec_agg ra ON ra.comanda_id = c.id
WHERE c.deleted_at IS NULL
  AND c.status = 'fechada'
  AND ABS(round(c.discount_amount - (ra.sum_rec_original - ra.sum_rec_net), 2)) >= 0.01
ORDER BY c.created_at DESC;

-- ============================================================================
-- D6. Recebíveis ativos sem linhas OU com final_amount = 0 e pagamentos posted
-- ============================================================================
WITH line_counts AS (
  SELECT receivable_id, COUNT(*) AS line_count
  FROM public.hub_receivable_lines
  GROUP BY receivable_id
),
posted AS (
  SELECT receivable_id, round(COALESCE(SUM(amount), 0), 2) AS posted_total
  FROM public.hub_payments
  WHERE status = 'posted'
  GROUP BY receivable_id
)
SELECT
  'D6_EMPTY_LINES_OR_ZERO_FINAL_WITH_POSTED' AS check_code,
  r.clinic_id,
  r.id AS receivable_id,
  r.comanda_id,
  r.status,
  r.original_amount,
  r.final_amount,
  COALESCE(lc.line_count, 0) AS line_count,
  COALESCE(p.posted_total, 0) AS posted_total,
  r.created_at
FROM public.hub_receivables r
LEFT JOIN line_counts lc ON lc.receivable_id = r.id
LEFT JOIN posted p ON p.receivable_id = r.id
WHERE r.deleted_at IS NULL
  AND (
    (r.status IN ('pending', 'partially_paid', 'paid') AND COALESCE(lc.line_count, 0) = 0)
    OR (r.final_amount < 0.01 AND COALESCE(p.posted_total, 0) >= 0.01)
  )
ORDER BY r.created_at DESC;

-- ============================================================================
-- D7. Comandas reabertas (adicionais / vacina / vermífugo pós-fechamento)
--     onde o desconto total aplicado nos recebíveis ativos excedeu
--     hub_comandas.discount_amount em >= R$ 0,01 (desconto fantasma re-rateado)
-- ============================================================================
WITH non_return_adjs AS (
  SELECT receivable_id, round(COALESCE(SUM(amount), 0), 2) AS manual_adj_total
  FROM public.hub_financial_adjustments
  WHERE adjustment_type IN ('discount', 'credit', 'manual_adjustment')
  GROUP BY receivable_id
),
rec_disc AS (
  SELECT
    r.comanda_id,
    COUNT(*) AS receivable_count,
    round(COALESCE(SUM(
      GREATEST(
        0,
        (r.original_amount - COALESCE(r.net_amount_at_sale, r.final_amount)) - COALESCE(a.manual_adj_total, 0)
      )
    ), 0), 2) AS header_discount_applied_total
  FROM public.hub_receivables r
  LEFT JOIN non_return_adjs a ON a.receivable_id = r.id
  WHERE r.comanda_id IS NOT NULL
    AND r.deleted_at IS NULL
    AND r.status <> 'cancelled'
    AND r.parent_receivable_id IS NULL
  GROUP BY r.comanda_id
)
SELECT
  'D7_REOPENED_COMANDA_EXCEEDED_HEADER_DISCOUNT' AS check_code,
  c.clinic_id,
  c.id AS comanda_id,
  c.status,
  c.discount_amount AS comanda_header_discount,
  rd.receivable_count,
  rd.header_discount_applied_total,
  round(rd.header_discount_applied_total - c.discount_amount, 2) AS excess_discount_delta,
  c.created_at
FROM public.hub_comandas c
JOIN rec_disc rd ON rd.comanda_id = c.id
WHERE c.deleted_at IS NULL
  AND round(rd.header_discount_applied_total - c.discount_amount, 2) >= 0.01
ORDER BY c.created_at DESC;

-- ============================================================================
-- D7B. Divergência entre hub_comandas.discount_amount e SUM(header_discount_applied)
--      em recebíveis raiz ativos (>= R$ 0,01). Classifica limitação de backfill vs
--      inconsistência operacional (somente leitura; sem autocorreção).
-- ============================================================================
WITH rec_hdr AS (
  SELECT
    comanda_id,
    COUNT(*) AS receivable_count,
    COUNT(*) FILTER (WHERE COALESCE(header_discount_applied, 0) = 0) AS zero_hdr_count,
    COUNT(*) FILTER (WHERE COALESCE(header_discount_applied, 0) > 0) AS positive_hdr_count,
    round(COALESCE(SUM(COALESCE(header_discount_applied, 0)), 0), 2) AS sum_hdr_disc,
    round(COALESCE(SUM(GREATEST(0,
      original_amount - COALESCE(net_amount_at_sale, final_amount + COALESCE(returned_amount, 0))
    )), 0), 2) AS derived_hdr_disc
  FROM public.hub_receivables
  WHERE deleted_at IS NULL
    AND status <> 'cancelled'
    AND parent_receivable_id IS NULL
    AND comanda_id IS NOT NULL
  GROUP BY comanda_id
)
SELECT
  'D7B_COMANDA_VS_HEADER_DISCOUNT_APPLIED_COLUMN' AS check_code,
  c.clinic_id,
  c.id AS comanda_id,
  c.status AS comanda_status,
  c.origin_type,
  round(COALESCE(c.discount_amount, 0), 2) AS comanda_header_discount,
  rh.sum_hdr_disc AS header_discount_applied_total,
  rh.derived_hdr_disc,
  rh.receivable_count,
  rh.zero_hdr_count,
  rh.positive_hdr_count,
  round(COALESCE(c.discount_amount, 0) - rh.sum_hdr_disc, 2) AS column_delta,
  CASE
    WHEN rh.positive_hdr_count = 0
      AND rh.zero_hdr_count > 0
      AND ABS(round(COALESCE(c.discount_amount, 0) - rh.derived_hdr_disc, 2)) < 0.01
      THEN 'backfill_limitation_fallback_ok'
    WHEN rh.positive_hdr_count = 0
      AND rh.zero_hdr_count > 0
      AND rh.derived_hdr_disc < 0.01
      AND COALESCE(c.discount_amount, 0) >= 0.01
      THEN 'backfill_ambiguous_risk_ghost_discount'
    WHEN ABS(round(COALESCE(c.discount_amount, 0) - rh.sum_hdr_disc, 2)) >= 0.01
      THEN 'amount_mismatch_review'
    ELSE 'other'
  END AS classification,
  c.opened_at,
  c.closed_at
FROM public.hub_comandas c
JOIN rec_hdr rh ON rh.comanda_id = c.id
WHERE c.deleted_at IS NULL
  AND ABS(round(COALESCE(c.discount_amount, 0) - rh.sum_hdr_disc, 2)) >= 0.01
ORDER BY ABS(round(COALESCE(c.discount_amount, 0) - rh.sum_hdr_disc, 2)) DESC, c.opened_at;

-- ============================================================================
-- D8. Consumo clínico (vacina, vermífugo, medicação) com restock vendável
--     indevido (hub_receivable_product_restock) ou dupla reposição
--     (hub_receivable_product_restock + hub_vaccination_reversed/hub_deworming_reversed)
-- ============================================================================
SELECT
  'D8_CLINICAL_CONSUMPTION_INVALID_OR_DOUBLE_RESTOCK' AS check_code,
  ci.clinic_id,
  ci.comanda_id,
  ci.id AS comanda_item_id,
  ci.origin_type,
  ci.origin_id,
  rl.id AS receivable_line_id,
  rl.receivable_id,
  sm_restock.id AS restock_movement_id,
  sm_restock.qty AS restock_qty,
  sm_restock.created_at AS restock_at,
  sm_prev.id AS preventive_reversal_movement_id,
  sm_prev.reference_type AS preventive_reversal_type,
  sm_prev.qty AS preventive_reversal_qty,
  sm_prev.created_at AS preventive_reversal_at
FROM public.hub_comanda_items ci
JOIN public.hub_receivable_lines rl
  ON rl.comanda_item_id = ci.id
 AND rl.clinic_id = ci.clinic_id
JOIN public.hub_stock_movements sm_restock
  ON sm_restock.clinic_id = ci.clinic_id
 AND sm_restock.movement_type = 'adjustment_in'
 AND sm_restock.reference_type IN ('hub_receivable_product_restock', 'hub_receivable_line_removed')
 AND sm_restock.reference_id = rl.id
LEFT JOIN public.hub_stock_movements sm_prev
  ON sm_prev.clinic_id = ci.clinic_id
 AND sm_prev.movement_type = 'adjustment_in'
 AND sm_prev.reference_type IN ('hub_vaccination_reversed', 'hub_deworming_reversed')
 AND sm_prev.reference_id = ci.origin_id
WHERE ci.origin_type IN ('vaccination', 'deworming', 'medication_product')
ORDER BY sm_restock.created_at DESC;

-- ============================================================================
-- D9. Créditos de cliente potencialmente duplicados ANTES da criação de payment_id
--     (migration 194): múltiplos movimentos `out` sem payment_id no mesmo recebível
--     via reason/notas, ou >1 movimento `out` ligado ao mesmo payment_id (pós-194).
--     Somente leitura — não corrige automaticamente.
-- ============================================================================
WITH credit_outs AS (
  SELECT
    m.clinic_id,
    m.guardian_id,
    m.payment_id,
    m.amount,
    m.reason,
    m.created_at,
    m.id AS movement_id,
    NULLIF(substring(COALESCE(m.reason, '') from
      '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'), '')::uuid AS reason_uuid
  FROM public.hub_customer_credit_movements m
  WHERE m.direction = 'out'
),
dup_by_payment AS (
  SELECT clinic_id, payment_id, COUNT(*) AS cnt, round(SUM(amount), 2) AS sum_amount
  FROM credit_outs
  WHERE payment_id IS NOT NULL
  GROUP BY clinic_id, payment_id
  HAVING COUNT(*) > 1
),
dup_pre_payment_id AS (
  SELECT
    p.clinic_id,
    p.id AS payment_id,
    p.receivable_id,
    p.amount AS payment_amount,
    COUNT(m.*) AS orphan_out_count,
    round(COALESCE(SUM(m.amount), 0), 2) AS orphan_out_sum
  FROM public.hub_payments p
  JOIN public.hub_customer_credit_movements m
    ON m.clinic_id = p.clinic_id
   AND m.direction = 'out'
   AND m.payment_id IS NULL
   AND (
     m.reason ILIKE '%' || p.id::text || '%'
     OR m.reason ILIKE '%' || p.receivable_id::text || '%'
   )
  WHERE p.payment_method = 'customer_credit'
    AND p.status IN ('posted', 'reversed')
  GROUP BY p.clinic_id, p.id, p.receivable_id, p.amount
  HAVING COUNT(m.*) > 1
     OR round(COALESCE(SUM(m.amount), 0), 2) > round(p.amount, 2) + 0.009
)
SELECT
  'D9_DUPLICATE_CUSTOMER_CREDIT_OUT' AS check_code,
  clinic_id,
  payment_id,
  NULL::uuid AS receivable_id,
  cnt AS movement_count,
  sum_amount,
  'post_194_payment_id_unique_violators' AS kind
FROM dup_by_payment
UNION ALL
SELECT
  'D9_DUPLICATE_CUSTOMER_CREDIT_OUT' AS check_code,
  clinic_id,
  payment_id,
  receivable_id,
  orphan_out_count AS movement_count,
  orphan_out_sum AS sum_amount,
  'pre_payment_id_orphan_heuristic' AS kind
FROM dup_pre_payment_id
ORDER BY kind, clinic_id;

ROLLBACK;
