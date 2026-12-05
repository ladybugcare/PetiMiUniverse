# Frente Independente P0 — Plano de Correção de Mutações em Recebíveis Pagos e Descontos Pós-Faturamento (`G-03` Financeiro)

> **STATUS: IMPLEMENTAÇÃO ENTREGUE NA FRENTE INDEPENDENTE — EM VALIDAÇÃO COMPLEMENTAR (05/12/2026).**
> - **Migration:** `backend/database_migrations/petimi_hub/194_hub_financial_integrity_g03.sql` (+ diagnóstico readonly em `diagnostics/`).
> - **Escopo entregue (referência):** recebíveis complementares atômicos, `header_discount_applied`, crédito do tutor com `payment_id`, idempotência e RPCs atômicas com ordem canônica de locks.
> - **Regra de isolamento:** permanece **separada** do módulo Fiscal. O Fiscal (Fatia 3+) **consome** esses invariantes nos snapshots (`header_discount_applied_cents`, `parent_receivable_id`) sem alterar Financeiro/Caixa/Estoque.
> - **Regra de dados históricos:** **nenhum registro histórico será alterado automaticamente.** Consultas SQL **somente leitura** para diagnóstico permanecem válidas.

---

## 1. Inventário Completo dos Caminhos de Escrita Investigados

| # | Rota / Função | Permissão atual | Transação / Lock | Comportamento atual | Classificação |
|---|---|---|---|---|---|
| **W1** | `DELETE /api/hub/finance/receivables/:id/product-lines/:lineId` → `deleteHubFinanceReceivableProductLine` (`hubFinancialController.ts:1823-1890`) | `hub.inventory.write` (`routes/index.ts:2165`) — **nem exige permissão financeira!** | Sem transação SQL e sem `FOR UPDATE` (3 escritas separadas: `restoreSaleStockIn` → `DELETE hub_receivable_lines` → `UPDATE hub_receivables` → `recalculateReceivableStatus`) | **Não valida `rec.status`** (aceita `paid`, `cancelled`, `refunded`!), não valida `returned_amount`, faz **hard-delete** da linha, reverte estoque via `adjustment_in` e diminui `original_amount`/`final_amount` sem checar se `sum(posted_payments) > new_final_amount`. | **BUG FINANCEIRO P0** |
| **W2** | `POST /api/hub/finance/receivables/:id/product-lines` → `postHubFinanceReceivableProductLine` (`hubFinancialController.ts:1669-1819`) | `hub.inventory.write` (`routes/index.ts:2159`) — **sem `hub.receivables.manage` nem `hub.financial.write`!** | Sem transação SQL / sem `FOR UPDATE` (cria linha → baixa estoque → atualiza `hub_receivables`; rollback manual parcial se estoque falhar) | Bloqueia apenas `cancelled` e `refunded`; **aceita incluir produto em recebível `paid`** sem permissão gerencial, sem `reason` e sem evento de auditoria na comanda, reabrindo um recebível quitado para `partial` e deixando `net_amount_at_sale` divergente da soma das linhas. | **BUG FINANCEIRO P0** |
| **W3** | `POST /api/hub/finance/receivables/:id/service-lines` → `postHubFinanceReceivableServiceLine` (`hubFinancialController.ts:1922-2055`) | `hub.receivables.manage` (somente `CADMIN`, `routes/index.ts:2171`) | Sem `FOR UPDATE` no recebível (inserção de linha + `applyReceivableLineDelta` em queries separadas) | Fluxo intencional de gestão de cobrança (CADMIN, exige `reason`, registra `recordComandaEvent`). Porém: (a) em recebível `paid`, muda `original_amount`/`final_amount` mantendo `net_amount_at_sale` congelado no valor antigo (quebrando a invariante `final_amount + returned_amount ≈ net_amount_at_sale` usada no balance/rateio); (b) falta serialização concorrente com `hub_post_payment`. | **FLUXO LEGÍTIMO COM RISCO DE INVARIANTE/CONCORRÊNCIA** (refinar desenho: idealmente gerar cobrança complementar vinculada em vez de mutar recebível quitado, ou versionar `net_amount_at_sale` com lock) |
| **W4** | `DELETE /api/hub/finance/receivables/:id/service-lines/:lineId` → `deleteHubFinanceReceivableServiceLine` (`hubFinancialController.ts:2057-2124`) | `hub.receivables.manage` (somente `CADMIN`, `routes/index.ts:2177`) | Sem `FOR UPDATE` no recebível | Restringe a linhas manuais (`line_kind = 'manual'`), exige `reason` e grava evento; **porém faz hard-delete** e diminui `final_amount` **sem bloquear quando `sum(posted_payments) > new_final_amount`**, podendo criar recebível sobrepago sem estorno/crédito registrado! | **BUG FINANCEIRO P0** (hard-delete + risco de `posted > final_amount`) |
| **W5** | `PATCH /api/hub/comandas/:id` → `patchHubComanda` (`hubComandasController.ts:7865-7963`) | `hub.receivables.create` (`routes/index.ts:2094`) | Sem `FOR UPDATE`; recalcula `hub_comandas` e sincroniza apenas `series_invoice` | Permite alterar `hub_comandas.discount_amount` **mesmo quando parte ou totalidade dos itens já foi faturada em `hub_receivables`**, gerando divergência entre o total/desconto exibido na comanda e os recebíveis já emitidos/pagos. | **BUG FINANCEIRO P1** |
| **W6** | `PATCH /api/hub/comandas/:id/items/:itemId` (`hubComandasController.ts:6985-7050`) e `DELETE /api/hub/comandas/:id/items/:itemId` | `hub.receivables.create` | Checa `hub_receivable_lines` com `comanda_item_id = itemId` (sem lock de concorrência contra checkout simultâneo) | Já bloqueia edição de item faturado (`409`), porém possui janela de corrida TOCTOU se checkout rodar em paralelo no mesmo milissegundo. | **FLUXO LEGÍTIMO (endurecer lock)** |
| **W7** | `POST /api/hub/finance/receivables/:id/product-returns` → `hub_return_receivable_product_lines` (`164_hub_return_receivable_product_lines.sql`) | `hub.financial.write` | RPC transacional com lock canônico `receivable -> payments` | Caminho legítimo para devolução de produto pós-pagamento: preserva `original_amount` e `net_amount_at_sale`, registra `hub_product_return_events`, `hub_financial_adjustments`, `hub_stock_movements` e trata excedente financeiro explicitamente. | **FLUXO LEGÍTIMO** |
| **W8** | `POST /api/hub/finance/payments/:id/reverse` → `hub_reverse_payment` (`166_hub_reverse_payment_lock_order.sql`) | `hub.payments.reverse` | RPC transacional com lock canônico `receivable -> payments` | Caminho legítimo para anulação (`payment_reversal`) ou reembolso (`refund`), preservando soft-reverse (`status = 'reversed'`) e bloqueando inconsistência quando `returned_amount > 0`. | **FLUXO LEGÍTIMO** |
| **W9** | `POST /api/hub/finance/receivables/:id/cancel` → `postHubFinanceReceivableCancel` (`hubFinancialController.ts:2789-2942`) | `hub.financial.write` | Exige 0 pagamentos `posted` | Caminho legítimo para cancelar recebível não pago (`reissue_billing` ou `void_sale`), exigindo confirmação explícita para retorno de estoque. | **FLUXO LEGÍTIMO** |

---

## 2. Separação Clara: Bugs Financeiros vs Fluxos Legítimos

### O que são BUGS financeiros reais (devem ser corrigidos)
1. **Exclusão de linha de produto em recebível pago, parcialmente pago, cancelado ou reembolsado (`W1`):**
   - Viola o fluxo de devolução (`W7`), faz reversão de estoque indevida via `hub_receivable_line_removed`, executa hard-delete perdendo trilha contábil e permite `posted_payments > final_amount` sem estorno nem crédito ao cliente.
   - Além disso, está exposta para qualquer perfil com `hub.inventory.write` (ex.: área `estoque`), sem permissão financeira.
2. **Inclusão de produto em recebível já pago (`W2`) sem permissão financeira e sem atomicidade:**
   - Permite que um usuário de estoque altere uma cobrança já quitada, mudando `status` de `paid` para `partial` sem `reason`, sem evento de comanda e corrompendo `net_amount_at_sale`.
3. **Exclusão de linha de serviço manual reduzindo `final_amount` abaixo dos pagamentos ativos (`W4`):**
   - Cria estado impossível no ledger (`netPaidEffective > final_amount`), sem gerar reembolso nem crédito ao cliente, e apaga a linha por hard-delete.
4. **Alteração de `hub_comandas.discount_amount` quando já existem itens faturados (`W5`):**
   - Dessincroniza o cabeçalho da comanda (e cupom/PDF) em relação aos recebíveis já faturados e pagos.
5. **Ausência de lock transacional (`FOR UPDATE`) em `W1`–`W4`:**
   - Concorrência entre `hub_post_payment` (que usa `FOR UPDATE` em `hub_receivables`) e mutações fora de transação em `hub_receivable_lines` pode produzir corrida de saldo e `recalculateReceivableStatus` inconsistente.

### O que são FLUXOS LEGÍTIMOS (preservar ou direcionar para o caminho correto)
1. **Devolução de produto já faturado/pago:** deve usar exclusivamente `POST /api/hub/finance/receivables/:id/product-returns` (`hub_return_receivable_product_lines`), que preserva imutabilidade de `original_amount`/`net_amount_at_sale`, registra `hub_product_return_events` e devolve ou credita o excedente de forma auditada.
2. **Anulação ou reembolso de pagamento:** deve usar exclusivamente `POST /api/hub/finance/payments/:id/reverse` (`hub_reverse_payment`).
3. **Complementação de cobrança após recebível já pago (serviço ou produto adicional esquecido):**
   - Fluxo recomendado após aprovação: **não mutar** recebível `paid`; criar um **novo recebível complementar** vinculado à mesma comanda (ou recebível pai via `parent_receivable_id` / mesma `comanda_id`), mantendo o recebível quitado imutável e preservando `net_amount_at_sale`.
   - Alternativa transitória (se produto optar por manter `W3` apenas para `CADMIN` antes da migração para recebível complementar): exigir RPC transacional com `FOR UPDATE` no recebível, bloquear exclusão caso `posted_payments > new_final_amount` e impedir qualquer exclusão hard-delete quando já houve pagamento.
4. **Correção de erro de lançamento ANTES de qualquer pagamento (`posted_payments = 0` e `status = 'pending'`):**
   - Permitida via cancelamento + reemissão (`reissue_billing`) ou edição controlada com permissão financeira (`hub.financial.write`), dentro de transação SQL com `FOR UPDATE`, sem nunca deixar `final_amount < 0`.

---

## 3. Plano de Correção Financeira Independente (Sujeito à Aprovação)

### Fase F1 — Proteções imediatas de integridade (RPCs + permissões + validações)
1. **Corrigir permissões em `routes/index.ts`:**
   - Exigir `hub.financial.write` (ou `hub.receivables.manage`) em `POST/DELETE /finance/receivables/:id/product-lines` (além de validação de estoque no backend), removendo o acesso puramente por `hub.inventory.write`.
2. **Bloquear mutações destrutivas em recebíveis com pagamento ativo ou encerrados (`W1`, `W2`, `W4`):**
   - `deleteHubFinanceReceivableProductLine`: bloquear com `409` se `status IN ('paid', 'partial', 'cancelled', 'refunded')` ou se `sum(posted_payments) > 0` ou `returned_amount > 0` — orientando explicitamente para `product-returns` (devolução) ou `reverse` (estorno) antes de cancelar/reemitir.
   - `postHubFinanceReceivableProductLine`: bloquear com `409` se `status IN ('paid', 'cancelled', 'refunded')` (ou se já houver pagamento `posted > 0`, orientando criação de cobrança complementar).
   - `deleteHubFinanceReceivableServiceLine`: exigir verificação transacional (`FOR UPDATE`) impedindo qualquer redução que deixe `netPaidEffective > new_final_amount`; substituir hard-delete por soft-void / linha de ajuste auditada quando houver histórico financeiro, ou exigir estorno prévio.
3. **Proteger `hub_comandas.discount_amount` em `patchHubComanda` (`W5`):**
   - Se a comanda possuir qualquer linha em `hub_receivable_lines` vinculada a recebível não cancelado, bloquear alteração de `discount_amount` com `409` (ou restringir desconto exclusivamente a itens ainda abertos em campo separado), preservando a coerência comanda ↔ recebíveis.
4. **Atomicidade e ordem canônica de locks:**
   - Mover mutações permitidas de linhas de recebível (`pending` sem pagamentos) para RPC SQL adquirindo `FOR UPDATE` em `hub_receivables` antes de alterar linhas e estoque (mesma ordem canônica de `164`/`166`).

### Fase F2 — Fluxo limpo de cobrança complementar (evolução de `W3`)
- Avaliar com Produto/Financeiro a substituição da inclusão de serviço em recebível `paid` por criação explícita de **recebível complementar** na mesma comanda, eliminando a única exceção que reabre recebíveis quitados.

### Fase F3 — Suíte de Testes de Regressão Financeira (Jest / integração)
- `DELETE /product-lines/:lineId` em recebível `paid`, `partial`, `cancelled` e `refunded` → retorna `409`, mantém linha, estoque e saldo intactos.
- Usuário com apenas `hub.inventory.write` (sem permissão financeira) → retorna `403`.
- `POST /product-lines` em recebível `paid` → retorna `409`, mantém recebível `paid` e `net_amount_at_sale` intacto.
- `DELETE /service-lines/:lineId` quando `posted_payments > new_final_amount` → retorna `409`, impedindo sobrepagamento silencioso.
- `PATCH /comandas/:id` tentando mudar `discount_amount` com itens já faturados → retorna `409`.
- Teste de concorrência: pagamento simultâneo (`hub_post_payment`) × remoção de linha em recebível `pending` → apenas um vence atomicamente, sem jamais produzir `posted > final_amount`.
- Verificação de não regressão nos fluxos legítimos: `hub_return_receivable_product_lines`, `hub_reverse_payment` e `postHubFinanceReceivableCancel` continuam passando integralmente.

---

## 4. Estratégia Não Destrutiva de Diagnóstico de Registros Históricos (Somente Leitura)

> **PROIBIDO alterar registros históricos automaticamente.** As consultas abaixo são **exclusivamente `SELECT`** para identificar eventuais anomalias já existentes e gerar relatório para revisão conjunta de Engenharia + Financeiro + Cliente antes de qualquer decisão.

### Query 1 — Recebíveis onde pagamentos líquidos ativos superam `final_amount` (risco direto de `W1`/`W4`)
```sql
WITH posted AS (
  SELECT receivable_id, COALESCE(SUM(amount), 0) AS posted_total
  FROM hub_payments
  WHERE status = 'posted'
  GROUP BY receivable_id
),
line_refunds AS (
  SELECT receivable_id, COALESCE(SUM(amount), 0) AS line_refund_total
  FROM hub_financial_adjustments
  WHERE adjustment_type = 'line_refund'
  GROUP BY receivable_id
)
SELECT
  r.clinic_id,
  r.id AS receivable_id,
  r.status,
  r.original_amount,
  r.net_amount_at_sale,
  r.final_amount,
  r.returned_amount,
  COALESCE(p.posted_total, 0) AS posted_total,
  COALESCE(lr.line_refund_total, 0) AS line_refund_total,
  (COALESCE(p.posted_total, 0) - COALESCE(lr.line_refund_total, 0)) AS net_paid_effective,
  (COALESCE(p.posted_total, 0) - COALESCE(lr.line_refund_total, 0) - r.final_amount) AS overpayment_delta
FROM hub_receivables r
LEFT JOIN posted p ON p.receivable_id = r.id
LEFT JOIN line_refunds lr ON lr.receivable_id = r.id
WHERE (COALESCE(p.posted_total, 0) - COALESCE(lr.line_refund_total, 0)) > (r.final_amount + 0.009)
ORDER BY r.created_at DESC;
```

### Query 2 — Quebra de invariante `final_amount + returned_amount` vs `net_amount_at_sale`
```sql
SELECT
  r.clinic_id,
  r.id AS receivable_id,
  r.status,
  r.original_amount,
  r.net_amount_at_sale,
  r.final_amount,
  r.returned_amount,
  ((r.final_amount + COALESCE(r.returned_amount, 0)) - r.net_amount_at_sale) AS invariant_delta
FROM hub_receivables r
WHERE r.net_amount_at_sale IS NOT NULL
  AND ABS((r.final_amount + COALESCE(r.returned_amount, 0)) - r.net_amount_at_sale) > 0.009
ORDER BY r.created_at DESC;
```

### Query 3 — Soma atual das linhas (`hub_receivable_lines`) divergente de `original_amount`
```sql
WITH line_sums AS (
  SELECT receivable_id, COALESCE(SUM(line_total), 0) AS sum_lines, COUNT(*) AS line_count
  FROM hub_receivable_lines
  GROUP BY receivable_id
)
SELECT
  r.clinic_id,
  r.id AS receivable_id,
  r.status,
  r.original_amount,
  COALESCE(ls.sum_lines, 0) AS sum_lines,
  COALESCE(ls.line_count, 0) AS line_count,
  (r.original_amount - COALESCE(ls.sum_lines, 0)) AS lines_delta
FROM hub_receivables r
LEFT JOIN line_sums ls ON ls.receivable_id = r.id
WHERE r.status NOT IN ('cancelled')
  AND ABS(r.original_amount - COALESCE(ls.sum_lines, 0)) > 0.009
ORDER BY r.created_at DESC;
```

### Query 4 — Reversões de estoque por remoção de linha em recebíveis com pagamento ativo (`hub_receivable_line_removed`)
```sql
SELECT
  sm.clinic_id,
  sm.id AS stock_movement_id,
  sm.reference_id AS removed_line_id,
  sm.quantity,
  sm.created_at,
  sm.notes
FROM hub_stock_movements sm
WHERE sm.reference_type = 'hub_receivable_line_removed'
ORDER BY sm.created_at DESC;
```

### Query 5 — Comandas parcialmente/totalmente faturadas com divergência entre `discount_amount` da comanda e soma dos descontos aplicados nos recebíveis
```sql
WITH rec_agg AS (
  SELECT
    comanda_id,
    COUNT(*) AS receivable_count,
    COALESCE(SUM(original_amount), 0) AS sum_rec_original,
    COALESCE(SUM(COALESCE(net_amount_at_sale, final_amount)), 0) AS sum_rec_net
  FROM hub_receivables
  WHERE comanda_id IS NOT NULL
    AND status <> 'cancelled'
  GROUP BY comanda_id
)
SELECT
  c.clinic_id,
  c.id AS comanda_id,
  c.status,
  c.subtotal_amount,
  c.discount_amount AS comanda_discount,
  c.total_amount AS comanda_total,
  ra.receivable_count,
  ra.sum_rec_original,
  ra.sum_rec_net,
  (ra.sum_rec_original - ra.sum_rec_net) AS implied_receivable_discount
FROM hub_comandas c
JOIN rec_agg ra ON ra.comanda_id = c.id
WHERE ABS(c.discount_amount - (ra.sum_rec_original - ra.sum_rec_net)) > 0.009
  AND c.status = 'fechada'
ORDER BY c.created_at DESC;
```
