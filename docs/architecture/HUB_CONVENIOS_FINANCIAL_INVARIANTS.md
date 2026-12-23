# Invariantes financeiros — Convênios e múltiplos pagadores

Fonte de verdade das fórmulas e proteções. Modelo físico: [HUB_CONVENIOS_ARCHITECTURE.md](./HUB_CONVENIOS_ARCHITECTURE.md).

**Status:** contrato aprovado na Fase 0. A Fase 1C deve tornar canônicas as fórmulas **antes** da Fase 2. A Fase 1A local não alterou fórmulas, cobertura, saldos, checkout, settle nem o índice `uniq_hub_receivable_lines_comanda_item_cover`.

---

## 1. Responsabilidades

**[Produto]** D05. Um item de comanda, uma ou mais parcelas. Soma das parcelas ativas = valor comercial devido à clínica.

Particular atual = uma parcela 100% tutor.

Não criar recebível de valor zero. Coparticipação arrecadada pela operadora não gera receita da clínica.

## 2. Cobertura e unicidade

**[Schema]** Hoje: `UNIQUE (comanda_item_id) WHERE covers_comanda_item`. Motivo: anti-corrida de checkout (migration 182).

**[Proposta]** Depois da Fase 2:

```text
UNIQUE (clinic_id, payer_share_id) WHERE covers_share
+ soma das parcelas cobertas = valor comercial do item
```

Não dropar o índice 182 sem esse substituto ativo na mesma transação de migration, com teste de concorrência.

Reissue libera cobertura; `void_sale` / `refunded` seguem a semântica atual de `covers_comanda_item`, generalizada para a parcela.

Complementar continua existindo para acréscimo posterior, **não** para ratear o item original.

## 3. Fórmulas canônicas

Nenhuma tela calcula saldo por conta própria. Um módulo único alimenta lista, detalhe, pública, Recebe, caixa, CRM, aging e bundle.

### 3.1 Visão operacional

Estado do atendimento/comanda: aberta, encerrada, cancelada; operação concluída ou não.

Não depende da quitação do repasse.

### 3.2 Visão comercial interna

- `commercial_total`: soma dos itens, líquido de desconto comercial da clínica
- inclui responsabilidade do tutor e da operadora
- **não** é o valor a cobrar do tutor

### 3.3 Visão do tutor

- `tutor_commercial`: soma das parcelas do tutor
- `tutor_billed`: parcelas do tutor já faturadas
- `tutor_received`: pago líquido efetivo dos recebíveis do tutor
- `tutor_adjusted` / `tutor_refunded`: ajustes aplicáveis ao tutor
- `tutor_unbilled`: parcelas do tutor ainda não faturadas
- `tutor_balance_due`: unbilled líquido + residual dos recebíveis do tutor
- `tutor_collectible`: saldo elegível para caixa, link público e Recebe
- inadimplência do tutor: só `tutor_balance_due` vencido, nunca o da operadora

### 3.4 Visão da operadora

Espelho da visão do tutor, com estados extras: previsto, aprovado, faturado, em contestação, recusado, perda reconhecida. Recusa não migra para `tutor_balance_due`.

### 3.5 Visão global

Consolidado interno: comercial, faturado, recebido, ajustado, estornado, a faturar, saldo a receber (tutor + operadora). Uso interno. Não alimenta comanda pública nem Recebe.

### 3.6 Fórmulas propostas (T04)

**[Proposta]** Enquanto a Fase 2 não existir, tutor = 100% do comercial e as fórmulas abaixo devem coincidir com o detalhe atual da comanda. Dinheiro em `numeric(14,2)`, arredondado a 2 casas. Residual de centavo na última parcela do item.

```text
commercial_total     = Σ item.commercial_net
tutor_commercial     = Σ share.tutor
insurer_commercial   = Σ share.insurer
# invariante: tutor_commercial + insurer_commercial = commercial_total

received_party       = Σ posted_payment − Σ line_refund   (só recebíveis daquele responsável)
billed_party         = Σ receivable.final_amount ativos daquele responsável
unbilled_party       = parcelas do responsável ainda sem cobertura ativa
balance_due_party    = unbilled_party + residual dos recebíveis do responsável
tutor_collectible    = max(0, tutor_balance_due) elegível a caixa/pública/Recebe
global_balance_due   = tutor_balance_due + insurer_balance_due
```

Pública e Recebe usam só `tutor_*`. Lista, detalhe, bundle, caixa e aging declaram a visão que consomem. Não recalcular por tela.

### 3.7 Distinções obrigatórias

| Termo | Significado |
|-------|-------------|
| Valor comercial | O devido à clínica pelo item/atendimento |
| Faturado | Já virou recebível |
| Recebido | Pagamento posted líquido |
| Ajustado | Desconto, crédito, write-off, ajuste manual |
| Estornado | Reversão/refund |
| A faturar | Parcela ainda sem cobertura |
| Saldo a receber | Residual de um responsável |
| Elegível para cobrança | Só tutor, e só o collectible |
| Inadimplência | Atraso do responsável daquele título |
| Encerramento operacional | Fim do atendimento; independente do repasse |

### 3.8 Divergências atuais a corrigir na Fase 1C

**[Código]** Detalhe usa pago líquido (posted − refund de linha). Lista comenta “pago bruto” e soma posted. Lista aproxima `balance_due`; sem recebível cai em `total_amount − paid_total`.

**[Código]** `receivableBalanceAmount` do bundle do tutor faz `final − posted` sem refund de linha.

**[Proposta]** Fase 1C unifica no pago líquido efetivo do ledger (`hub_net_paid_effective` / detalhe da comanda). Documentar evolução compatível dos campos `paid_total` e `balance_due` (T04): clínicas só particulares devem continuar vendo o mesmo número de hoje no detalhe, que já é a fórmula mais correta.

Tolerâncias atuais a preservar: recebível `0.009`; comanda/caixa `0.02`. Dinheiro em `numeric(14,2)` e `round(..., 2)`. Residual de centavo na última parcela.

## 4. Consumidores atuais

Todos devem passar a declarar **qual visão** consomem.

| Consumidor | Hoje | Visão alvo |
|------------|------|------------|
| Comanda interna / lista / PDF | totais globais | comercial + tutor + operadora |
| Comanda pública | totais comerciais e item cheio | só tutor |
| PetMi Recebe | residual dos recebíveis / `balance_due` | `tutor_collectible` |
| Checkout / settle / preview | itens inteiros, guardian da comanda | parcelas do responsável do grupo |
| Caixa / pending / auto-close | `balance_due` global | pendência de caixa = tutor; repasse não prende |
| CRM / ficha tutor / pet / balcão | saldo da comanda | tutor |
| Aging / dashboard / relatórios | recebíveis pendentes | filtrar responsável; aging da operadora separado |
| Orçamento | total da proposta | particular até virar comanda; convênio fora da pública do tutor se houver valor de operadora |
| Bundle de tutor | saldo simplificado | só recebíveis do tutor, fórmula canônica |
| Cancelamento / estorno | ledger atual | por recebível/parcela |
| Export CSV | o que a API devolve | mesmo contrato da API |

## 5. Pagamentos, ajustes, estornos

Reusar `hub_payments`, `hub_financial_adjustments`, settle, reverse, refund, complementar, idempotência e locks da 194/205.

Pagamento parcial e agrupado: uma transação pode liquidar vários recebíveis **do mesmo responsável**. Não misturar tutor e operadora no mesmo link público.

Cancelamento e reemissão: por recebível/parcela. Reemitir o tutor não reabre a parcela da operadora, e o inverso.

## 6. Concorrência e idempotência

Preservar ordem de locks da 194: advisory → comanda → guardian se crédito → recebíveis → pagamentos → linhas → lotes.

Checkout/settle/Recebe/sync/auto-close continuam idempotentes. Unique de parcela impede corrida de duas coberturas da mesma parcela.

## 7. Encerramento operacional

`status` da comanda e conclusão clínica não esperam operadora. `financial_status` atual (`open` / `awaiting_balance` / `balanced`) não pode significar “tutor deve” se só faltar repasse (T04). Proposta: status operacional separado das visões de saldo; `awaiting_balance` do particular permanece o saldo do tutor.

## 8. Comanda pública

O tutor vê procedimentos, coparticipação dele, itens particulares, indicação de cobertura, pagamentos dele e saldo dele.

Não vê negociado, repasse, saldo da operadora nem divergência interna.

A API (`buildPublicComandaResponse` hoje) é a barreira. UI sozinha não basta. Teste de contrato obrigatório.

## 9. PetMi Recebe

Cobra `tutor_collectible`. Repasse pendente não gera nova tentativa contra o tutor nem mantém intent pelo valor comercial cheio.

## 10. Comissão

**[Produto]** D04. Uma apuração por procedimento/item, não por parcela.

Base percentual: valor comercial líquido devido à clínica, após descontos/ajustes já previstos na política atual, não o `sale_amount` particular.

Executor ausente: pendência, não bloqueio. Backfill sem duplicar e sem reescrever snapshot financeiro.

T08 documenta recusa/perda/estorno **antes** da Fase 6. Sem ciclo novo de pagamento.

## 11. Estoque

Baixa única por execução/item (`encounter_out` ou `sale_out`). Unique de referência permanece. Parcela financeira não gera segundo movimento.

## 12. Compatibilidade histórica

Recebíveis atuais = tutor. Sem recálculo de valores históricos. Sem backfill financeiro automático. Relatórios antigos continuam interpretáveis como visão do tutor, que então coincidia com o global.
