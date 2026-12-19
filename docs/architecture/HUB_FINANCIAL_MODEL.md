# PetMi Hub — Modelo financeiro (MVP e evolução)

Este documento define a **fonte da verdade** financeira operacional do Hub e o fluxo único aplicável a Banho e Tosa, Clínica, Orçamentos e módulos futuros (Hotel, Creche, etc.).

## Fluxo único (sem exceções)

```text
Finalizar operação (ou proposta aceite no caso de orçamento)
  → Revisar cobrança (UI)
  → Gerar cobrança (ação explícita)
  → hub_receivables + hub_receivable_lines
  → hub_payments (um ou vários por recebível)
```

- **Não** criar recebível em: conclusão de `hub_grooming_sessions`, `completeHubEncounter`, nem ao gravar `hub_quotes.status = accepted`.
- O estado **`paid` em `hub_appointments`**, se existir, é apenas **UX/cache** opcional após o recebível estar quitado — **nunca** substitui o ledger para relatórios.

## Entidades principais

### `hub_receivables`

Valor a receber, ligado a uma **fonte** operacional.

- `source_type`: `grooming_session` | `encounter` | `quote` | `appointment` | `manual` | (reservado: `inventory_sale`, …)
- `source_id`: UUID da fonte.
- `guardian_id` (cliente), `unit_id`, `clinic_id`.
- `original_amount`, `final_amount`, `status` (`pending` | `partially_paid` | `paid` | `cancelled` | `refunded`), `due_date`, notas.
- **Unicidade:** um recebível “ativo” por `(clinic_id, source_type, source_id)` quando `status <> cancelled` e `deleted_at` nulo.

### `hub_receivable_lines`

Linhas de detalhe (serviço, quantidade, preço) após **Gerar cobrança** — obrigatório para auditoria e rankings (“top serviços”).

### `hub_financial_adjustments`

Alterações posteriores com rastreio: `discount`, `credit`, `write_off`, `refund`, `manual_adjustment`; `amount`, `reason`, `created_by`, `created_at`.

**Convenção de montante:** documentar no código da API se valores de desconto são **positivos** que reduzem `final_amount` (recomendado para leitura humana).

### `hub_payments`

Pagamento liquidado: `receivable_id`, `amount`, `payment_method` (`pix` | `cash` | `credit_card` | `debit_card` | `transfer` | `payment_link` | `customer_credit` | `other`), parcelas, `payment_date`, `external_reference`, ligação opcional a sessão de caixa.

**Taxas da maquininha (estimativa):** `hub_clinic_settings.card_machine_fees` guarda faixas `%` por método (`debit_card` / `credit_card`) e intervalo de parcelas. No checkout, a UI mostra taxa e líquido; ao registrar o pagamento, o ledger grava snapshot em `hub_payments.card_fee_rate_percent` / `card_fee_amount` / `net_amount`. Não altera o valor cobrado do tutor nem cria despesa automática.

**`payment_link` no MVP:** é apenas **rótulo de forma de pagamento** para baixa manual (“recebi via link externo”). Não gera URL, não chama gateway e não liquida recebível sozinho. Integração com gateway / Payment Intent fica **fora do escopo atual** (ver secção abaixo).

### `hub_expenses` (Fase 2)

Despesa operacional por unidade: `clinic_id`, `unit_id`, `amount`, `category` (supplies, services, utilities, payroll, rent, marketing, other), `description`, `expense_date`, `payment_method` opcional, notas. Usada no dashboard gerencial e no fluxo de caixa (saídas). Modelo **caixa** — o registro já representa a saída realizada.

### `hub_payables` (contas a pagar)

Obrigação da clínica a um credor (honorário profissional, serviço terceiro, etc.):

- `payee_staff_member_id` / `payee_name` — credor (preferir staff da equipe; nome livre no lançamento manual).
- `source_type`: `surgery` | `manual` | `recurrence`; `source_id` + `source_role` (ex.: Anestesista) para idempotência na equipe cirúrgica. Em recorrência, `source_id` aponta o contrato.
- `status`: `pending` | `paid` | `cancelled`; `due_date`; liquidação v1 em `paid_at` + `payment_method`.
- `category`: `professional_fee` | mesmas de `hub_expenses`.
- `hub_payable_schedules`: contrato contínuo (semanal, quinzenal ou mensal) com credor, valor e `until_date` opcional. Ao abrir a lista ou o resumo do dia, o sistema materializa títulos `pending` só do mês corrente e do próximo (`America/Sao_Paulo`). Título pago não muda. Competência editada à mão (`recurrence_detached`) sai do contrato. Pausar interrompe a geração; encerrar cancela pendentes com vencimento depois de hoje.

**Regra de produto:** o valor em `hub_payables` é **custo interno da clínica**. Não entra na comanda nem no recebível do tutor. Se a clínica quiser cobrar anestesia/serviço ao tutor, usa o catálogo (`hub_surgery_services` com `billing_mode = charge`) de forma independente.

Saídas no dashboard / fluxo de caixa = `hub_expenses` + payables com `status = paid` no período (`paid_at`). KPI separado: soma dos `pending`.

### Caixa (`hub_cash_sessions`, `hub_cash_movements`)

Sessão por unidade (no máximo **uma** `open` por `unit_id`, índice parcial único); movimentos `withdrawal` (sangria), `deposit` (suprimento), etc.

**Fechamento:** manual (operador informa `closing_balance`) ou **automático overdue** após meia-noite (`America/Sao_Paulo`): job `POST /api/hub/finance/cash-sessions/auto-close-overdue` (auth `CRON_SECRET`) fecha sessões ainda `open` com dia civil de `opened_at` anterior a hoje, faz handoff leave_pending das comandas abertas → recebíveis `pending`, e grava `closing_balance = expected_balance`, `difference_amount = 0`, `auto_closed = true`.

**Independência do Financeiro:** PIX/cartão/transferência/link/crédito **não** exigem sessão aberta. Dinheiro operacional do balcão exige. Correção histórica em dinheiro usa `posting_kind = historical_correction` sem sessão. Sessões fechadas têm snapshot imutável; impactos posteriores vão em `hub_cash_session_post_close_adjustments`.

### Datas e relatórios

- Pagamentos persistem `payment_date` (efetivo) e `created_at` (registro). A data comercial da venda fica em `hub_comandas.sale_date` e, no faturamento, em `hub_receivables.competence_date`. `created_at` e `opened_at` continuam sendo o instante do lançamento.
- Competência efetiva do cobrado = `competence_date` quando preenchida; senão o dia civil de `created_at` em `America/Sao_Paulo`. `competence_date` nulo continua significando “sem competência informada”.
- Recebido continua em `payment_date`. Venda com data passada e recebimento na hora usa a data da venda no pagamento, salvo dinheiro que ainda está na gaveta de hoje (`payment_date` = agora, sessão aberta). Dinheiro já conferido entra como `historical_correction`, sem sessão.
- Estoque baixa no lançamento. NFC-e/NFS-e continua no dia da emissão. Caixa fechado não é reaberto.
- Relatórios de fluxo de caixa e recebido bruto aceitam `date_basis=payment_date|created_at`.
- **Dia civil dos relatórios** = `America/Sao_Paulo` (início 00:00 / fim 23:59:59.999 −03:00). Pagamento às 22h BRT entra no dia civil brasileiro, não no próximo dia UTC.
- Totais de reembolso usam só `adjustment_type = refund`; anulações entram em acertos (`payment_reversal`).

### Glossário de relatórios (não misturar)

| Termo | Domínio | Fonte | Competência | Não inclui |
|--------|---------|--------|-------------|------------|
| **Cobrado** | Comercial | `hub_receivables` / linhas (`net_amount_at_sale`, `line_total`) | competência efetiva: `competence_date`, ou `created_at` se nula (dia SP) | Pagamentos posteriores; devolução posterior no ticket histórico |
| **Recebido bruto** | Caixa registrado | `hub_payments.amount` com `status = posted` | `payment_date` ou `created_at` (dia SP) | Receita líquida comercial; margem |
| **Taxa estimada** | Informativo | `hub_payments.card_fee_amount` | Mesmo período do recebido | Não vira `hub_expenses` automático; **não** reduz o KPI principal |
| **Recebido líquido (taxa)** | Informativo | `net_amount` / bruto − taxa | Mesmo período do recebido | Não substitui o recebido bruto na UI |
| **A receber** | Saldo | Recebíveis `pending` / `partially_paid` | `as_of` (aging) | Movimentação de caixa do dia |
| **Margem** | Comercial líquido − CMV | Product sales (`unit_cost_amount`) | Cobrança + devoluções comerciais | Recebido bruto |
| **Comissão** | Fórmula própria | Snapshots de comissão | Ver relatório de comissões | Recebido bruto / ticket |

**Proibido** chamar pagamento `posted` de “faturamento”. Top clientes ranqueia por **recebido bruto**. Top serviços soma `line_total` na competência efetiva da cobrança e **não** abate devolução comercial. Saldo físico da gaveta (dinheiro + suprimento − sangria) é outro domínio — cartão não entra na gaveta.

### Estorno vs reembolso

- `hub_payments.status`: `posted` | `reversed` (nunca DELETE no estorno).
- Anulação de lançamento → `hub_financial_adjustments.adjustment_type = payment_reversal`.
- Reembolso efetivo ao cliente → `adjustment_type = refund` + `refund_method` / `refund_effective_date`.
- Saldos ativos somam só pagamentos `posted`.

## Atendimentos sem cobrança

Episódios **concluídos na operação** sem recebível ativo e sem **waive** de faturação.

**Fontes MVP:**

| Fonte | Critério “concluído” |
|--------|----------------------|
| Banho e Tosa | `hub_grooming_sessions.grooming_stage = closed` |
| Clínica | `hub_encounters.status = completed` |
| Orçamento | `hub_quotes.status = accepted` e faturação ainda em `awaiting_billing` |

**Saída da lista:**

1. Foi criado `hub_receivables` para a fonte, **ou**
2. **Waive:** `billing_waived_at` + `billing_waive_reason` obrigatório na fonte (`hub_grooming_sessions`, `hub_encounters`, `hub_quotes`).

## Orçamentos — faturação pós-aceite

- **`accepted`:** o cliente aceitou a proposta — **não** cria recebível.
- **`billing_state`** em `hub_quotes`: `none` | `awaiting_billing` | `receivable_created`.
- Ao concluir conversão para tutor (`accepted`), definir `billing_state = awaiting_billing` até **Gerar cobrança**.
- CTA na UI: **Gerar cobrança** (igual Grooming/Clínica).

## Payment Intent / Petmi Recebe (add-on)

Cobrança online ao tutor via add-on **Petmi Recebe** (primeiro provedor: InfinitePay). Independente da assinatura SaaS Mercado Pago.

```text
Receivable(s) → PaymentIntent (link) → ProviderTransaction (payment_check) → hub_post_payment
```

- `payment_link` no enum de `hub_payments` continua como **baixa manual** de link externo.
- Baixa automática Recebe usa `pix` / `credit_card` conforme `capture_method`, sem taxa de maquininha local.
- Ver [ADR_HUB_RECEBE_INFINITEPAY.md](./ADR_HUB_RECEBE_INFINITEPAY.md) e [HUB_RECEBE_FOUNDER_RUNBOOK.md](./HUB_RECEBE_FOUNDER_RUNBOOK.md).

## Comissões (fase 3 + produtos + grupo)

Regras por **serviço** (`hub_service_type_id`), **grupo** (`service_group`) **ou** **produto** (`hub_inventory_item_id`) — exatamente um alvo por regra. Taxas são **clinic-wide** (não por profissional/unidade). O flag legado `hub_inventory_items.generates_staff_commission` está depreciado e não entra no cálculo.

**Matching (não cumulativo):** linha de produto → só regra de produto; linha de serviço → tipo específico (inclui rate 0%) **vence** regra de grupo do mesmo `service_group`. Variantes de preço (porte/pelo/faixa) **não** são alvo — o `%` incide sobre a **base líquida comercial** da linha (`commission_basis_amount`, após desconto de cabeçalho rateado). Taxas de maquininha **não** entram na base.

**Staff:** serviço → executor (`executed_by` / tosador da sessão em adicional); L&T → motorista da rota (`service_executor`) ou previsto no agendamento (`planned_driver`, provisório e sobrescrevível pelo da rota); produto → vendedor (`sale_author`). Relatórios leem o snapshot; alteração de regra só afeta vendas futuras.

### `hub_commission_rules`

- `clinic_id` + alvo: `hub_service_type_id` **ou** `hub_inventory_item_id` **ou** `service_group` (CHECK: exatamente um preenchido; slugs conhecidos).
- No máximo uma regra activa por clínica+serviço, clínica+produto ou clínica+grupo (índices únicos parciais com `deleted_at IS NULL`).
- `basis`:
  - `percent_of_sale` — % sobre a base líquida da linha (já escala com quantidade/desconto);
  - `fixed_per_sale` — valor fixo **uma vez por linha** (mesmo com várias unidades), limitado ao total da linha;
  - `fixed_per_unit` — valor fixo **× quantidade** da linha, limitado ao total da linha.
- `rate` (numeric), `active`, `notes`, `created_at` / `updated_at`, `deleted_at` (soft delete).
- Apuração e preview usam o mesmo matcher; relatório gerencial / Minhas leem `commission_*` congelados em `hub_receivable_lines`.

## Permissões (alvo)

- `hub.financial.read` — listagens, dashboard, “sem cobrança”, pré-visualização de comissões.
- `hub.financial.write` — despesas, waive, **regras de comissão** (criar/editar/remover).
- `hub.receivables.create` — gerar cobrança.
- `hub.cash.session` — abrir/fechar caixa, sangria/suprimento (operador de gaveta; `CFINANCE` **não** tem).
- `hub.cash.receive` — registrar pagamento operacional.
- `hub.payments.reverse` — anulação de lançamento e reembolso efetivo.
- `hub.financial.adjust` — correção histórica em dinheiro.

## Integração multi-unidade

Todas as consultas filtram por `clinic_id`; quando aplicável, por `unit_id` do contexto do utilizador.
