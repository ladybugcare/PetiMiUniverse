# PetMi Hub — Gestão financeira gerencial (esboço)

**Status:** esboço de produto/arquitetura (sem implementação).  
**Profundidade:** gestão da clínica (meta vs realizado, DRE simplificada, conciliação manual). **Não** ERP, plano de contas contábil completo nem Open Finance nesta fatia.  
**Referências:** [HUB_FINANCIAL_MODEL.md](./HUB_FINANCIAL_MODEL.md), [PRODUCT_BOUNDARIES.md](./PRODUCT_BOUNDARIES.md), catálogo de relatórios em `@petimi/hub-reports-contract`.

## Objetivo

Dar ao gestor três capacidades que o Financeiro/Caixa operacional **não** cobrem hoje:

1. **Previsão orçamentária** — metas por período e comparação com o realizado.
2. **DRE gerencial** — resultado do período em estrutura fixa e legível.
3. **Conciliação bancária** — bater extrato da conta com o que o Hub registrou.

O Hub continua com **financeiro simples** (comanda → recebível → pagamento, despesas, payables, caixa). Esta área é **leitura + planejamento gerencial** sobre esse ledger — não um segundo caixa.

## Fronteira de produto

```text
Financeiro operacional (hoje)
  Comanda → Recebível → Pagamento
  Despesas / Payables / Caixa
        │
        │  agrega / cruza
        ▼
Gestão financeira gerencial (este esboço)
  Previsão orçamentária · DRE · Conciliação bancária
```

| Superfície | Público | Job |
|------------|---------|-----|
| **Financeiro** (`/hub/financeiro`) | Operação + financeiro do dia | Recebíveis, despesas, payables, fluxo operacional |
| **Caixa** (`/hub/caixa`) | Balcão | Sessão, conferência, sangria/suprimento |
| **Orçamento** (`/hub/orcamentos`) | Comercial | Proposta (quote) para tutor/prospect — **não** é orçamento de gestão |
| **Gestão financeira** (nova) | Gestor (`CMANAGER` / admin) | Meta, resultado do exercício gerencial, conciliar banco |
| **Relatórios** | Vários | Inclui atalho para DRE; não substitui a área de gestão |

**Pedido de “ficar no Financeiro”:** satisfaz-se com menu **próximo** (grupo Gestão) e **dados derivados** do mesmo domínio. **Não** fundir UX com Caixa/comandas — operador e gestor têm jobs diferentes.

## Glossário (não misturar)

Alinhado ao glossário de [HUB_FINANCIAL_MODEL.md](./HUB_FINANCIAL_MODEL.md). Termos novos desta área:

| Termo | Significado neste esboço | Não confundir com |
|--------|---------------------------|-------------------|
| **Orçamento gerencial / previsão orçamentária** | Metas de receita/despesa por mês e categoria, definidas pelo gestor | **Orçamento** comercial (`hub_quotes`) |
| **Realizado (receita)** | **Recebido bruto**: `hub_payments` com `status = posted`, base `payment_date` (dia civil `America/Sao_Paulo`) | “Cobrado”, “faturamento”, ticket histórico |
| **Realizado (despesa)** | `hub_expenses` no período + `hub_payables` com `status = paid` (`paid_at`) | Payable `pending` / valor `estimated` (previsão operacional até a fatura) |
| **DRE gerencial** | Demonstração simplificada de resultado do período a partir do ledger Hub | DRE contábil / fiscal; fluxo de caixa |
| **Fluxo de caixa** (relatório existente `cash-flow`) | Entradas e saídas dia a dia (pagamentos, despesas, depósitos, sangrias) | Resultado econômico da DRE |
| **Conciliação bancária** | Matching extrato ↔ lançamentos Hub | Conferência de gaveta do Caixa; conciliação de adquirente (fase futura) |

### O que cada visão responde

| Visão | Pergunta | Base principal |
|-------|----------|----------------|
| Visão financeira (`finance-overview`) | Quanto entrou, o que está a receber, destaques | Recebido bruto, aging, rankings |
| Fluxo de caixa (`cash-flow`) | Como o dinheiro moveu no período | Pagamentos + despesas + movimentos de caixa |
| **DRE gerencial** | Qual o resultado do período (receita − custos/despesas) | Recebido bruto − reembolsos − CMV − despesas/payables pagos (− taxas informativas) |
| **Previsão orçamentária** | Estamos no caminho da meta? | Meta cadastrada vs realizado (mesmas bases da DRE/glossário) |
| **Conciliação bancária** | O extrato bate com o Hub? | Linhas de extrato vs pagamentos/despesas/payables/caixa |

## 1) Previsão orçamentária

### Problema

O gestor precisa definir metas mensais/anuais e acompanhar previsto vs realizado por unidade.

### MVP

- Escopo: **uma unidade** + **um ano civil** + linhas por **mês** × **categoria**.
- Categorias de **despesa**: reutilizar as de `hub_expenses` / payables (`supplies`, `services`, `utilities`, `payroll`, `rent`, `marketing`, `professional_fee`, `other`, …).
- Categorias de **receita** (MVP): buckets simples — no mínimo **Receita total**; evolução natural: por setor (mesmo critério de “Movimentação por setor”).
- UI: grade mês × categoria; status `draft` → `published` (publicado fica imutável salvo nova versão simples: um orçamento ativo por unidade/ano).
- Comparação **previsto vs realizado** na mesma tela (ou aba), com as bases do glossário:
  - linhas de receita → recebido bruto (`payment_date`);
  - linhas de despesa → expenses + payables pagos no mês.
- Permissões: `hub.budget.read` / `hub.budget.write` (perfil gestor/admin).

### Fontes de dados (leitura)

- Metas: novas tabelas (ex.: `hub_budget_plans`, `hub_budget_lines`) — a definir na implementação.
- Realizado: agregações já usadas em dashboard/relatórios financeiros (`hub_payments`, `hub_expenses`, `hub_payables`).

### Insumo operacional distinto

Payables com `amount_mode = estimated` servem à **previsão até a conta chegar** no módulo de contas a pagar. Isso **não** é o orçamento gerencial; no máximo aparece como insight (“há X estimado em aberto”), sem misturar no grid de metas.

### Fora do MVP

Forecast automático por IA; rateio multi-unidade; versionamento avançado; integração contábil; metas por profissional/serviço.

## 2) Demonstração do resultado do exercício (DRE gerencial)

### Problema

Ver o **resultado do período** em estrutura de DRE, sem confundir com fluxo de caixa.

### Base travada (MVP)

- **Receita bruta = recebido bruto** (`hub_payments.amount`, `status = posted`), competência de caixa por **`payment_date`**, dia civil `America/Sao_Paulo`.
- Toggle futuro para regime de competência / “cobrado” fica **fora do MVP** (só citar na UI como evolução).

### Estrutura fixa (MVP)

1. Receita bruta (recebido bruto)  
2. (−) Deduições / reembolsos (`hub_financial_adjustments` com `adjustment_type = refund` no período)  
3. (=) Receita líquida  
4. (−) CMV (custo histórico de produtos vendidos — mesmo domínio do relatório de vendas por produto / margem)  
5. (−) Despesas por categoria (`hub_expenses` + payables `paid`)  
6. (−) Taxas de cartão (**linha informativa / destacada**): soma de `card_fee_amount` — **não** vira `hub_expenses` automático (regra atual do modelo financeiro)  
7. (=) **Resultado gerencial do período**

Filtros: unidade, período (`from`/`to` ou atalhos), `date_basis` alinhado aos relatórios existentes quando fizer sentido para a receita.  
Export PDF no padrão Hub. Card também no catálogo de **Relatórios** (categoria financeiro), além da área Gestão financeira.

### Fontes de dados

Somente leitura do ledger existente; sem novo “lançamento de DRE”. A DRE é **projeção agregada**, não livro-razão.

### Fora do MVP

Plano de contas; DRE fiscal; consolidação multi-clínica; auditoria contábil; regime de competência completo.

## 3) Conciliação bancária

### Problema

Bater o extrato da conta corrente/pix com pagamentos e saídas registrados no Hub.

### MVP

- Cadastro de **conta bancária** por unidade (apelido, banco, últimos dígitos; sem saldo Open Finance).
- Importação de extrato: **CSV** com mapeamento de colunas (data, valor, descrição) e/ou inclusão manual de linhas do extrato.
- **Sessão de conciliação** por conta + intervalo de datas: saldo inicial/final informados no extrato (digitados) vs progresso de matching.
- Matching assistido: valor + data ± N dias (ex.: 3) contra:
  - `hub_payments` (`posted`);
  - `hub_expenses`;
  - `hub_payables` pagos;
  - movimentos de caixa relevantes (quando a conta for a “origem” operacional escolhida — regra fina na implementação).
- Estados por linha de extrato: `matched` | `ignored` | `unmatched`.
- Fechamento da sessão quando o gestor aceitar o período (mesmo com unmatched explícitos, se permitido com aviso).

### Fontes de dados

- Novas entidades: conta, import/linhas de extrato, sessão, vínculos de match (nomes a definir na implementação).
- Lado Hub: entidades financeiras já existentes (somente referência, sem alterar o significado operacional do pagamento).

### Fora do MVP

Open Finance / Pluggy; OFX automático; multi-conta avançada; conciliação de **maquininha/adquirente** como produto separado (fase futura citada, não acoplada a este MVP).

## Permissões (sugestão)

| Permissão | Uso |
|-----------|-----|
| `hub.budget.read` | Ver previsão e previsto vs realizado |
| `hub.budget.write` | Criar/editar/publicar orçamento gerencial |
| `hub.financial.read` | Suficiente para **ler** DRE (agrega ledger já coberto) |
| `hub.bank_reconciliation.read` | Ver contas, sessões e extratos |
| `hub.bank_reconciliation.write` | Importar, matchar, fechar sessão |

Perfis: priorizar `CMANAGER` / admin da clínica. Operador de caixa **não** precisa dessas permissões por padrão.

## Navegação (IA)

Em `HubSidebar`, grupo **Gestão** (não dentro do bloco operacional Financeiro + Caixa):

- **Gestão financeira** → `/hub/gestao-financeira` (hub com sub-rotas)
  - Previsão orçamentária  
  - DRE  
  - Conciliação bancária  

Atalho da DRE também em **Relatórios**. Caixa e Financeiro permanecem como estão.

## Fases de entrega (quando for implementar)

| Fase | Entrega | Motivo |
|------|---------|--------|
| **1** | DRE gerencial (só leitura + PDF + card em Relatórios) | Menor risco; reutiliza agregações; entrega valor imediato ao gestor |
| **2** | Previsão orçamentária (CRUD + previsto vs realizado) | Depende das mesmas bases de “realizado” que a DRE deixa explícitas |
| **3** | Conciliação bancária (contas, CSV, matching, sessão) | Maior esforço de modelo, import e UX |

Cada fase é uma fatia de produto + testes baratos; regressão E2E ampla só no gate.

## Riscos

- **Nome “Orçamento”:** conflito semântico com quotes comerciais — na UI usar **Previsão orçamentária** / **Orçamento gerencial**, nunca só “Orçamento”.
- **DRE vs fluxo de caixa:** educar na UI (subtítulo + link “ver fluxo de caixa”) para não misturar resultado com movimentação.
- **Taxa de cartão:** manter como linha informativa até existir despesa automática — senão o resultado gerencial diverge do ledger de despesas.
- **Pressão para “meter no Financeiro”:** resistir a abas dentro da página operacional; se necessário, só link de saída para Gestão financeira.
- **Expectativa contábil:** este esboço **não** substitui contador/ERP; texto de produto deve deixar isso claro.

## Handoff para implementação futura

- Objetivo da fatia: implementar fases 1→3 conforme acima.  
- Decisões travadas: profundidade gerencial; área sob Gestão; receita DRE = recebido bruto / `payment_date`; taxa de cartão informativa.  
- SHA/branch: n/a (só doc).  
- Testes: n/a.  
- Pendências: DDL concreto, contrato de API, copy final de categorias de receita, regra fina de quais movimentos de caixa entram na conciliação.  
- **Não fazer** nesta evolução inicial: Open Finance, plano de contas, misturar com `/hub/orcamentos`, alterar semântica de Caixa/comandas, criar recebível ou despesa a partir da DRE.
