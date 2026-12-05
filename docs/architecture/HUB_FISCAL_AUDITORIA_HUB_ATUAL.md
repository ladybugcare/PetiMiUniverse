# PetMi Hub Fiscal — Auditoria Somente Leitura do Hub Atual

> **STATUS: AUDITORIA TÉCNICA SOMENTE LEITURA (ETAPA 0 — GATE 0 FECHADO).**
> - **Data:** 03/12/2026.
> - **Escopo:** mapeamento do código e migrations existentes em `backend/src/` e `backend/database_migrations/` para avaliar prontidão e gaps para o Fiscal V1 (`NFS-e Nacional + NFC-e 65 SP`).
> - **Restrições preservadas:** zero alterações em código de produção, migrations, Financeiro, Caixa ou Estoque; zero contratações; Gate 0 permanece fechado.
> - **Documento principal da decisão:** [`HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md`](HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md).

---

## 1. Resumo da Investigação por Domínio

### 1.1 Como comandas e pagamentos se relacionam atualmente

1. **Comanda (`hub_comandas`) → Itens (`hub_comanda_items`):**
   - `hub_comandas` guarda `clinic_id`, `unit_id` (nullable), `guardian_id` (tornado nullable em `155_alter_hub_comandas_guardian_nullable.sql` para venda avulsa de balcão), `origin_type`, `origin_id`, `status` (`aberta | fechada | cancelada`), `subtotal_amount`, `discount_amount` e `total_amount` (`039_create_hub_comandas.sql:4-34`).
   - `hub_comanda_items` guarda `item_kind` (`service | product | fee`), `hub_service_type_id`, `hub_inventory_item_id`, `hub_inventory_lot_id`, `pet_id`, `quantity`, `unit_amount`, `discount_amount`, `line_total`, `origin_type`, `origin_id` e `package_balance_id` (`039a_create_hub_comanda_items.sql:4-24`; `078_alter_hub_comanda_items_package_balance.sql`).
2. **Checkout (`postHubComandaCheckout`) → Recebíveis (`hub_receivables` + `hub_receivable_lines`):**
   - No checkout (`backend/src/modules/hub/hubComandasController.ts:4155-4509`), os itens abertos (`open_item_ids`) são particionados em `groups` via `grouping: 'all' | 'by_pet' | 'manual'`.
   - **Relação 1:N comanda → recebíveis:** cada grupo não zerado gera um `hub_receivables` independente com `comanda_id`, `source_type = 'manual'` e `source_id = randomUUID()` (`hubComandasController.ts:4470-4479`, `186_hub_checkout_comanda_bill.sql:64-93`).
   - Cada item do grupo gera uma `hub_receivable_lines` com `comanda_item_id` e `covers_comanda_item = true`, protegida pelo índice parcial único `uniq_hub_receivable_lines_comanda_item_cover` (`182_uniq_hub_receivable_lines_comanda_item_cover.sql:75-77`).
   - **Execução atômica faturamento + baixa de estoque:** feita pela RPC `hub_checkout_comanda_bill` (`186_hub_checkout_comanda_bill.sql:6-280`, invocada via `billComandaCheckoutAtomic` em `backend/src/modules/hub/hubCheckoutBill.ts:235-309`).
   - **Caso de resgate de pacote (`line_total = 0`):** quando todos os itens estão cobertos por `package_balance_id`, a comanda pode fechar com **`receivableIds = []`** (nenhum `hub_receivables` criado) (`hubComandasController.ts:4511-4533`).
3. **Pagamentos (`hub_payments`) → Recebíveis (`hub_receivables`):**
   - `hub_payments` referencia **`receivable_id`** — **não** referencia `comanda_item_id` nem `receivable_line_id` (`035_create_hub_financial_core.sql:140-160`).
   - **Vínculo explícito existente:** quando o checkout utiliza `grouping: 'by_pet'` ou `'manual'`, cada pagamento enviado em `payments[]` informa `group_index`, que mapeia diretamente para o `receivable_id` daquele subconjunto específico de itens (`hubComandasController.ts:4166-4179, 4545-4548, 4633-4653`). Portanto, o vínculo explícito real no modelo atual é **`hub_payments → hub_receivables → hub_receivable_lines`**.
   - Um mesmo recebível aceita **múltiplos pagamentos** (múltiplos meios e pagamentos parciais), tanto no checkout (`payment_timing: 'on_checkout' | 'advance'`) quanto posteriormente no Financeiro (`postHubFinanceReceivablePayment`), sempre via RPC atômica `hub_post_payment` (`164_hub_return_receivable_product_lines.sql:228-378`).
   - **Métodos aceitos hoje:** `pix`, `cash`, `credit_card`, `debit_card`, `transfer`, `payment_link`, `customer_credit` (e `other` em ajustes/reembolsos — `056_alter_hub_clinic_settings_accepted_payment_methods.sql:6`, `044_create_hub_customer_credit_movements.sql:30-37`, `135_alter_hub_financial_adjustments_payment_link.sql:32`).
   - **Troco e dinheiro:** `hub_payments` guarda `amount` (valor efetivo aplicado ao recebível), `tendered_amount` (valor entregue pelo cliente) e `change_amount` (troco = `tendered_amount - amount`, não é receita) (`144_alter_hub_payments_tendered_change.sql:1-35`, `hubComandasController.ts:4714-4740`).
   - **Taxas de cartão:** `hub_payments` guarda `card_fee_rate_percent`, `card_fee_amount` e `net_amount` (`hubFinanceLedger.ts:1605-1634`). A taxa **não** altera `hub_payments.amount` nem `hub_receivables.final_amount`.
   - **Crédito de cliente (`customer_credit`):** consome saldo via `hub_customer_credit_movements` (`direction = 'out'`) e insere `hub_payments` com `payment_method = 'customer_credit'` (`hubComandasController.ts:4685-4740`). Exige `guardian_id` preenchido.

---

### 1.2 Como os descontos são distribuídos

1. **Desconto por item (nível 1):**
   - Em `hub_comanda_items`, cada linha tem `unit_amount`, `discount_amount` e `line_total = round2(quantity * unit_amount - discount_amount)` (`hubComandasController.ts:6923-6924, 7090`).
   - Ao gerar `hub_receivable_lines`, grava-se `unit_sale_amount = it.unit_amount` e `line_total = it.line_total` (`hubComandasController.ts:4462-4464`), **sem coluna `discount_amount` em `hub_receivable_lines`** (`035_create_hub_financial_core.sql:52-70`, `186_hub_checkout_comanda_bill.sql:104-172`).
2. **Desconto de cabeçalho da comanda (nível 2):**
   - `hub_comandas.discount_amount` reduz `total_amount = max(0, subtotal_amount - discount_amount)` (`hubComandasController.ts:6690-6710`).
   - No checkout, `openLinesHeaderDiscount` (`backend/src/modules/hub/comandaFinanceHandoff.ts:18-33`) calcula a fatia do desconto de cabeçalho aplicável aos itens abertos (integral se todos estão abertos; proporcional ao bruto se parte já foi faturada).
   - Entre os grupos (`groups`), o desconto é rateado proporcionalmente ao subtotal do grupo, jogando o resíduo no **último grupo faturável** (`hubComandasController.ts:4425-4434`).
   - No recebível criado: `original_amount = subtotal` (soma de `line_total`, já líquido do desconto por item) e `final_amount = net_amount_at_sale = subtotal - groupDiscount` (`186:85-87`).
3. **Distribuição do desconto de cabeçalho por linha:**
   - Para comissões/relatórios, o Hub já implementa `allocateLiquidLineAmounts` com **método do maior resto** garantindo $\sum \text{liquid}_i = \text{netAmountAtSale}$ (`backend/src/modules/hub/hubReceivableFinancialBalance.ts:185-238`).
   - Porém, na RPC SQL de devolução (`hub_return_receivable_product_lines`, `164_hub_return_receivable_product_lines.sql:712-751`), o rateio de cada linha usa `round(v_line.line_total * (v_net / v_rec.original_amount), 2)` isoladamente (sem maior resto), o que pode gerar divergência de ±R$ 0,01 ao devolver todas as linhas separadamente.

---

### 1.3 Como funcionam estornos e devoluções

1. **Anulação / Reembolso de pagamento (`hub_reverse_payment`):**
   - Definida em `166_hub_reverse_payment_lock_order.sql:4-185`, exposta em `postHubFinancePaymentReverse` (`hubFinancialController.ts:2154-2239`).
   - Dois modos: `payment_reversal` (anulação — reabre saldo do recebível para nova cobrança) e `refund` (reembolso — registra `hub_financial_adjustments` com `payment_id`, faz soft-reverse `status = 'reversed'` em `hub_payments`, trata caixa fechado via `hub_cash_session_post_close_adjustments`, devolve crédito se `customer_credit` e fecha o recebível como `refunded` se não restar pagamento `posted`, anulando a comanda via `tryVoidComandaAfterSaleFinanciallyEnded` em `hubFinancialController.ts:2210-2218`).
   - **Guarda de integridade existente:** se `returned_amount > 0`, bloqueia anular/reembolsar pagamento integral cujo efeito deixaria `posted < final_amount` (`166:76-85`).
2. **Devolução de mercadoria por linha (`hub_return_receivable_product_lines`):**
   - Definida em `164_hub_return_receivable_product_lines.sql:563-988`, exposta em `postHubFinanceReceivableProductReturn` (`hubFinancialController.ts:2964-3015`).
   - **Executa de forma acoplada na mesma transação:** valida linhas (`line_kind = 'product'`, com `item_id` e `lot_id`), cria `hub_product_return_events` (`sellable | unsellable`), insere `hub_stock_movements` (`adjustment_in`) quando `sellable`, calcula o excedente financeiro (`v_financial_now = max(0, max(0, posted - final_after) - line_refunds_before)`), cria `hub_financial_adjustments` + `hub_financial_adjustment_lines`, movimenta caixa/crédito, atualiza `returned_amount`/`final_amount` (preservando `original_amount` e `net_amount_at_sale`) e faz soft-reverse dos `hub_payments` restantes se `final_amount` zerar.
   - **Restrição estrutural:** `UNIQUE (receivable_line_id)` em `hub_product_return_events` e `hub_financial_adjustment_lines` (`164:86`, `hubInventoryStockUtils.ts:292-294, 444-456`) permite **apenas devolução da quantidade integral da linha** (não devolve 1 de 3 unidades da mesma linha).
3. **Cancelamento de recebível (`postHubFinanceReceivableCancel`):**
   - `hubFinancialController.ts:2789-2942`. Exige 0 pagamentos `posted`. Suporta `intent: 'reissue_billing'` (`cancel_rebill = true`, reabre itens da comanda) ou `void_sale` (`cancel_rebill = false`, encerra sem reabrir — `174_alter_hub_receivables_cancel_rebill.sql`, `hubReceivableCancelCoverage.ts`).
   - Estoque **não** é revertido automaticamente; só reentra com `confirm_stock_return = true` (`hub_confirm_receivable_product_return`).
4. **Cancelamento operacional (`hubComandaOperationalCancel.ts`):**
   - Se comanda aberta não tem pagamento: cancela recebíveis pendentes, faz `waive` na origem e marca comanda `cancelada`. Se tem pagamento: sinaliza `cancellation_pending_at` para resolução humana (`refund | customer_credit | keep_billing`).

---

### 1.4 Como funciona a movimentação e reversão de estoque

1. **Modelo de dados (`008_create_hub_inventory.sql`):**
   - `hub_inventory_items`, `hub_inventory_lots` e `hub_stock_movements` são escopados exclusivamente por **`clinic_id` — não existe coluna `unit_id` em nenhuma dessas 3 tabelas**.
   - Saldo por item e lote é calculado somando `hub_stock_movements` (`initial_in`, `purchase_in`, `adjustment_in` somam; `adjustment_out`, `sale_out`, `encounter_out` subtraem — `hubInventoryController.ts:44-90`).
2. **Saída por venda (`sale_out`):**
   - No checkout da comanda: executada atomicamente na RPC `hub_checkout_comanda_bill` (`186:183-273`), com `FOR UPDATE` ordenado por `lot_id`, checagem de validade do lote e idempotência por `uniq_hub_stock_movements_clinic_type_ref` (`reference_type = 'hub_comanda_item'`).
   - Em linha adicionada direto ao recebível (`postHubFinanceReceivableProductLine`, `hubFinancialController.ts:1775-1792`): usa `createSaleStockOut` com `reference_type = 'hub_receivable_line'`.
3. **Consumo clínico (`encounter_out`):**
   - Vacinas, vermífugos e medicações aplicadas em atendimento (`origin_type ∈ {'vaccination', 'deworming', 'medication_product'}`) já geram `encounter_out` no atendimento e **não** repetem `sale_out` no checkout (`comandaStockOut.ts:2-5`).
   - Porém, entram na comanda com `item_kind = 'product'` (`comandaStockOut.ts:17`).
4. **Reversão de estoque:**
   - Devolução `sellable`: `adjustment_in` com `reference_type = 'hub_receivable_product_restock'` e `reference_id = receivable_line_id` (`164:883-895`, `hubInventoryStockUtils.ts:283-286`).
   - Devolução `unsellable`: grava apenas `hub_product_return_events`, sem `adjustment_in` (`164:877-880`).
   - Remoção de linha de produto do recebível (`deleteHubFinanceReceivableProductLine`, `hubFinancialController.ts:1842-1857`): `adjustment_in` com `reference_type = 'hub_receivable_line_removed'`.
5. **Operações inexistentes hoje:** não há `movement_type` nem fluxo para **transferência entre unidades/CNPJs**, **devolução a fornecedor** ou **remessas**.

---

### 1.5 Como unidades e CNPJs são representados

1. **`clinics` (`BOOTSTRAP_NEW_SUPABASE_ALL_IN_ONE.sql:407-424`):**
   - Possui `id`, `name`, `cnpj text NOT NULL`, `address text` (campo único em texto livre), `city`, `state`, `phone`, `email`, `status`.
   - **Não possui:** razão social distinta de nome fantasia, `IE`, `IM`, regime tributário (`CRT`/`opSimpNac`/`regApTribSN`), `CNAE`, `CEP`, bairro, número, complemento nem código IBGE do município (`cMun`).
2. **`units` (`BOOTSTRAP_NEW_SUPABASE_ALL_IN_ONE.sql:763-782`; `backend/src/controllers/unitsController.ts:11-84, 504-636`):**
   - Possui `id`, `clinic_id`, `name`, `cnpj text` (**nullable/opcional**, sem unicidade nem obrigatoriedade), `address text NOT NULL` (texto livre único), `city`, `state`, `is_main`, `status`.
   - **Não possui:** os mesmos campos fiscais ausentes em `clinics` (`IE`, `IM`, `CRT`, `cMun`, endereço estruturado, vínculo de emitente fiscal, séries/numeração, certificados).
3. **`hub_guardians` (`001_create_hub_guardians.sql`, `007_alter_hub_guardians_client_profile.sql`):**
   - Já possui `client_kind` (`individual | company`), `full_name`, `legal_name`, `tax_id`, `postal_code`, `state`, `city`, `district`, `street`, `street_number`, `complement`.
   - **Faltam:** código IBGE (`cMun`), `IE` / indicador de contribuinte ICMS (`indIEDest`) para clientes PJ, e validação estrita de CPF/CNPJ (hoje `tax_id` é texto livre opcional).
4. **Catálogos (`hub_service_types` e `hub_inventory_items`):**
   - `hub_service_types` (`003_create_hub_service_types.sql`) e `hub_inventory_items` (`008_create_hub_inventory.sql`) possuem **zero campos fiscais** (`cTribNac`, `cTribMun`, `cNBS`, `NCM`, `CEST`, `CFOP`, `CSOSN`, `PIS/COFINS`, `orig`, `IBS/CBS`). `hub_inventory_items` já possui `ean` validado (`inventoryEan.ts`).

---

### 1.6 Invariantes financeiras existentes que precisam ser preservadas

| # | Invariante existente | Onde está garantida no código/banco |
|---|---|---|
| **IF-1** | Cada `comanda_item_id` tem no máximo **1 linha cobrindo** (`covers_comanda_item = true`) | `182_uniq_hub_receivable_lines_comanda_item_cover.sql:75-77` |
| **IF-2** | Faturamento de comanda + linhas + `sale_out` ocorrem na **mesma transação**, com `FOR UPDATE` ordenado nos lotes e idempotência de saída por referência | `186_hub_checkout_comanda_bill.sql:43-273` |
| **IF-3** | Pagamentos são atômicos com `FOR UPDATE` no recebível (anti-overpay), idempotência por `(clinic_id, idempotency_key)` e congelamento de `net_amount_at_sale` na 1ª entrada | `164_hub_return_receivable_product_lines.sql:228-378` (`hub_post_payment`) |
| **IF-4** | Ordem canônica de locks `receivable → payments` em `hub_post_payment`, `hub_reverse_payment` e `hub_return_receivable_product_lines` (elimina deadlock e corrida return × reverse) | `166_hub_reverse_payment_lock_order.sql:52-75`, `164:670-706` |
| **IF-5** | Modelo de saldo compartilhado: `final_amount + returned_amount ≈ net_amount_at_sale`, `original_amount` nunca é mutado em devoluções, `netPaidEffective = posted - line_refunds` | `hubReceivableFinancialBalance.ts:48-159`, `164:899-905` |
| **IF-6** | Pagamento estornado nunca sofre hard-delete no ledger normal (soft-reverse com `reversal_adjustment_id`); sessão de caixa fechada preserva snapshot via `hub_cash_session_post_close_adjustments` | `166:111-143`, `172_hub_cash_refund_drawer_no_double_count.sql` |
| **IF-7** | `hub_payments.amount` = valor efetivo (receita); troco (`change_amount`) e taxa de maquininha (`card_fee_amount`) ficam em colunas separadas e não distorcem a receita bruta | `144_alter_hub_payments_tendered_change.sql`, `hubFinanceLedger.ts:1605-1634` |
| **IF-8** | Estoque nunca é revertido automaticamente em cancelamento financeiro sem confirmação explícita de devolução física (`confirm_stock_return`) | `hubFinancialController.ts:2841-2867` |

---

## 2. Classificação de Gaps para Integração Fiscal Segura (P0 / P1 / P2)

> **Critério de severidade:**
> - **P0 (Bloqueante para o Fiscal V1):** sem endereçamento na arquitetura fiscal (Etapas 1–2), há risco direto de emissão inválida, duplicidade, divergência fiscal × contábil ou violação regulatória.
> - **P1 (Crítico / exige desenho explícito antes do GP):** produz inconsistências relevantes em cenários reais (centavos, devolução parcial, desconto por item, `detPag`, pacotes) e precisa de regra fechada no ADR/Etapa 1–2.
> - **P2 (Higiene / endurecimento operacional):** não bloqueia o núcleo, mas precisa de controle antes do GL1.

| ID | Sev. | Gap identificado | Evidência no código | Impacto fiscal e direção recomendada (para Etapa 1–2, sem alterar hoje) |
|---|---|---|---|---|
| **G-01** | **P0** | **Ausência de cadastro fiscal do emitente (multi-unidade / multi-CNPJ)** — `clinics` e `units` não possuem `IE`, `IM`, razão social fiscal, `CRT`/`opSimpNac`, `CNAE`, endereço estruturado nem `cMun` (IBGE 7 dígitos); `units.cnpj` é nullable e sem unicidade | `BOOTSTRAP_NEW_SUPABASE_ALL_IN_ONE.sql:407-424, 763-782`; `unitsController.ts:26, 632` | Impossível montar `<emit>` da NFC-e ou DPS da NFS-e (PoC 1 provou rejeição `E0041` se `cLocEmi` divergir da RFB). Criar entidade dedicada `fiscal_emitters` (vinculando `clinic_id`, `unit_id`, `CNPJ`, `IE`, `IM`, `cMun`, endereço estruturado, regime e status de onboarding) na camada fiscal. |
| **G-02** | **P0** | **Catálogos sem perfis fiscais** — `hub_service_types` e `hub_inventory_items` não têm `cTribNac`, `cTribMun`, `cNBS`, `NCM`, `CEST`, `CFOP`, `CSOSN`, `PIS/COFINS`, `orig` ou `IBS/CBS` | `003_create_hub_service_types.sql:4-16`; `008_create_hub_inventory.sql:51-77` | Impossível classificar itens para NFS-e/NFC-e ou separar mercadoria com/sem ST (Portaria SRE 20/2026). Criar tabela versionada de perfis fiscais vinculada por FK de leitura aos catálogos; item sem perfil bloqueia apenas o grupo fiscal. |
| **G-03** | **P0** | **Mutação/exclusão pós-faturamento em `hub_receivables` e `hub_receivable_lines`** — rotas permitem incluir ou **deletar** (`DELETE`) linhas de produto/serviço e alterar `original_amount`/`final_amount` mesmo em recebível já `paid`; `patchHubComanda` permite editar `discount_amount` em comanda com itens parcialmente faturados | `hubFinancialController.ts:1669-2140` (`delete` em `1863`); `hubReceivableServiceLine.ts:31-33`; `hubComandasController.ts:7929-7955` | Se uma linha for deletada ou editada após emissão de NFS-e/NFC-e, perde-se rastreabilidade e diverge do XML autorizado. **Solução na camada fiscal:** (a) snapshot imutável de itens/valores no momento da criação da obrigação; (b) guarda de integridade / detecção de divergência que gere pendência fiscal ou bloqueie edição destrutiva de linha já vinculada a documento vivo (a definir no ADR). |
| **G-04** | **P0** | **Estoque sem `unit_id` (escopo apenas `clinic_id`)** — todas as tabelas de inventário e movimentos compartilham um único saldo por clínica | `008_create_hub_inventory.sql:51-146`; `hubInventoryController.ts:63-90` | Em clínica multi-unidade com **múltiplos CNPJs/IEs**, o saldo de estoque não distingue qual estabelecimento/CNPJ possui a mercadoria. Na V1, exigir **regra explícita no onboarding**: multi-CNPJ só pode habilitar NFC-e se cada CNPJ operar em clínica isolada ou após segregação de estoque por unidade/estabelecimento; nunca misturar saldos fiscais entre CNPJs distintos. |
| **G-05** | **P0** | **Classificação fiscal ambígua de `item_kind = 'fee'` e consumo clínico (`encounter_out`)** — vacinas, vermífugos e medicações clínicas entram na comanda como `item_kind = 'product'` (`origin_type ∈ {vaccination, deworming, medication_product}`), embora já tenham saído por `encounter_out`; taxas (`fee`) não têm classificação fiscal definida | `hubComandasController.ts:1326, 1577, 4446-4450`; `comandaStockOut.ts:2-17` | Risco de emitir NFC-e de mercadoria para medicamento aplicado em consulta (que pela Q9 deve compor NFS-e) ou classificar erroneamente `fee` (leva-e-traz, taxa de internação). O splitter fiscal deve usar `(item_kind, origin_type, fiscal_profile_id)`, nunca apenas `item_kind`. |
| **G-06** | **P1** | **Perda da coluna `discount_amount` em `hub_receivable_lines`** — grava `unit_sale_amount` bruto e `line_total` já líquido do desconto por item, sem registrar o desconto da linha explicitamente | `035_create_hub_financial_core.sql:52-70`; `hubComandasController.ts:4462-4464, 6923-6924` | A NFC-e exige `vProd = qCom * vUnCom` e `vDesc` coerentes ao centavo. A camada fiscal precisará derivar `item_discount = max(0, round2(qty * unit_sale_amount - line_total))` (cruzando com `hub_comanda_items.discount_amount` quando presente) + somar o rateio do desconto de cabeçalho no snapshot imutável. |
| **G-07** | **P1** | **Devolução acoplada (estoque + financeiro na mesma RPC) e restrita à linha inteira** — `hub_return_receivable_product_lines` acopla devolução física, `adjustment_in` e estorno financeiro; `UNIQUE (receivable_line_id)` bloqueia devolver parte da quantidade da linha | `164_hub_return_receivable_product_lines.sql:86, 563-988`; `hubInventoryStockUtils.ts:292-294, 444-456` | (a) Comprando `qty = 3` na mesma linha e devolvendo `1`, o operador hoje não consegue registrar devolução parcial daquela linha. (b) Para manter independentes devolução física, estoque, estorno financeiro e regularização fiscal, a camada fiscal deve observar eventos existentes sem exigir acoplamento, e planejar evolução de quantidade parcial no backlog de domínio (fora da Etapa 0). |
| **G-08** | **P1** | **Rateio de desconto na devolução SQL sem método do maior resto** — `hub_return_receivable_product_lines` arredonda linha a linha (`round(line_total * factor, 2)`), diferente de `allocateLiquidLineAmounts` em TS | `164_hub_return_receivable_product_lines.sql:712-751`; `hubReceivableFinancialBalance.ts:185-238` | Possível diferença de R$ 0,01 entre o valor comercial devolvido no financeiro e o valor fiscal snapshotado do item. Documentar tolerância e usar o snapshot fiscal imutável como base do dossiê de devolução (sem alterar o cálculo do Financeiro). |
| **G-09** | **P1** | **Dados fiscais incompletos do cliente/destinatário (`hub_guardians`) e `guardian_id` nullable** — falta `cMun`, `IE`/`indIEDest` para PJ e validação estrita de CPF/CNPJ; venda avulsa permite `guardian_id = NULL` | `007_alter_hub_guardians_client_profile.sql:5-28`; `155_alter_hub_comandas_guardian_nullable.sql` | Venda avulsa sem CPF é válida na NFC-e (consumidor não identificado até o limite legal de SP), mas **exige conferência** na NFS-e (tomador opcional/obrigatório conforme município) e **exige `indIEDest`/PJ** para bloquear NFC-e quando destinatário for contribuinte de ICMS. |
| **G-10** | **P1** | **Mapeamento de meios de pagamento e dados de cartão para NFC-e (`detPag`)** — `hub_payments` não tem bandeira (`tBand`), CNPJ da credenciadora, código de autorização (`cAut`) nem mapeamento de `payment_link`/`customer_credit`/`other` para `tPag` | `035_create_hub_financial_core.sql:146-153`; `044_create_hub_customer_credit_movements.sql:30-37`; `135:32` | NFC-e exige `detPag/tPag` válido e, em `credit_card`/`debit_card`/`pix`, grupo `<card>` com `tpIntegra=2` (POS não integrado). `customer_credit` e `payment_link` precisam de mapeamento validado pelo contador (`Q-V1-03`). |
| **G-11** | **P1** | **Comandas de pacote (`package_purchase` × resgate `package_balance_id` sem recebível)** — resgate pode fechar com `receivable_ids = []` | `hubComandasController.ts:4511-4588` | Se o parecer contábil (Bloco 4, Q11) definir tributação no resgate em vez da compra do pacote, o gatilho fiscal **não** pode observar apenas `hub_receivables`; precisa observar também eventos de conclusão/resgate da comanda. |
| **G-12** | **P2** | **Rollback manual no checkout após `billComandaCheckoutAtomic`** — se falha o pagamento em `receive_now`, `rollbackReceivables` deleta `hub_payments`/`hub_receivables` fora da transação do faturamento | `hubComandasController.ts:4383-4411, 4590-4755` | Prova que a camada fiscal **nunca** pode disparar emissão síncrona no meio do checkout antes do retorno definitivo do pedido; deve consumir apenas estado pós-conclusão estável (outbox pós-commit). |
| **G-13** | **P2** | **`unit_id` nullable em `hub_comandas` e `hub_receivables`** — fallback silencioso para `resolveClinicDefaultUnitId` no checkout | `039_create_hub_comandas.sql:7`; `035:8`; `hubComandasController.ts:4366-4367` | Em clínica multi-unidade/multi-CNPJ, fallback implícito pode atribuir venda à unidade/CNPJ errado. Exigir `unit_id` explícito e congelado no snapshot da obrigação fiscal quando houver mais de 1 emitente ativo. |
| **G-14** | **P2** | **Ausência de namespace RBAC `hub.fiscal.*` e de eventos de transferência/devolução a fornecedor no Estoque** | `008_create_hub_inventory.sql:123-130`; `docs/architecture/PERMISSIONS_ROADMAP.md` | Necessário criar permissões fiscais granulares (`config`, `issue`, `cancel`, `reconcile`, `export`, `activate_prod`) na Etapa 1–2 e mapear no Estoque eventuais operações fora da V1 (POP-05). |

---

## 3. Conclusão da Auditoria

- A base financeira atual do PetMi Hub é **madura em atomicidade, idempotência e controle de concorrência** (`hub_checkout_comanda_bill`, `hub_post_payment`, `hub_reverse_payment`, `hub_return_receivable_product_lines`, `allocateLiquidLineAmounts`, `net_amount_at_sale`).
- **Não é necessário refatorar o Financeiro para viabilizar o Fiscal V1**, desde que a camada fiscal trabalhe como **derivada e desacoplada**, com **snapshots imutáveis**, entidade própria de **Emitente Fiscal (`fiscal_emitters`)** e **Perfis Fiscais versionados**, respeitando as guardas para os gaps **P0 (G-01 a G-05)** antes de iniciar a Etapa 1/2.
