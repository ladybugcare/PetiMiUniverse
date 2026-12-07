# PetMi Hub Fiscal V1 — Decisão de Produto (DP-FISCAL-001) e Roadmap

> **STATUS: DECISÃO APROVADA COM REFINAMENTOS (03/12/2026) + add-on preliminar (05/12/2026) + backlog pós-MVP Portal do Contador (06/12/2026). GATE 0 PERMANECE FECHADO.**
> - **Aprovação:** `DP-FISCAL-001` formalmente aprovada com travamento de `DA-01` e refinamentos de pagamentos/rateio, devoluções/POPs, indicadores de priorização da NF-e 55, onboarding fiscal por emitente e auditoria somente leitura do Hub atual.
> - **Comercialização (decisão preliminar 05/12/2026):** o módulo Fiscal será comercializado como **add-on** do PetMi Hub, podendo estar incluso em planos superiores. Contratos de entitlement/franquia/consumo são preparados na fundação; **sem** preços, limites definitivos ou cobrança nesta fase. Quatro controles independentes (feature flag · entitlement comercial · RBAC · autorização governamental); contratação do add-on **jamais** libera `tpAmb=1` sozinha. Ver `ADR-F06` em [`ADR_HUB_FISCAL_FUNDACAO.md`](ADR_HUB_FISCAL_FUNDACAO.md).
> - **Backlog pós-MVP (06/12/2026):** **Portal do Contador** registrado na §14 — documentação apenas; **fora** do escopo V1/V2 e **sem** implementação nesta fase. Deve permanecer compatível com perfis tributários versionados (`draft` → aprovação → publicação).
> - **Restrições preservadas:** este documento **não** é o `ADR_HUB_FISCAL.md` (que só será aberto após o Gate 0 `GO`), **não** altera `PRODUCT_BOUNDARIES.md` nem `HUB_FINANCIAL_MODEL.md`, e **não** autoriza emissão em produção nem alterações no Financeiro, Caixa ou Estoque. Zero contratações de fornecedores (inclui KMS).
> - **Autorização específica de desenvolvimento da fundação (`DEV-FISCAL-001`):** autoriza exclusivamente o desenvolvimento da fundação isolada em `development`/`staging` sob feature flag *fail-closed* e sem alterar o status `FECHADO` do Gate 0; ver [`HUB_FISCAL_DEV_AUTHORIZATION.md`](HUB_FISCAL_DEV_AUTHORIZATION.md), [`ADR_HUB_FISCAL_FUNDACAO.md`](ADR_HUB_FISCAL_FUNDACAO.md) e [`HUB_FINANCEIRO_G03_PLANO_CORRECAO_INDEPENDENTE.md`](HUB_FINANCEIRO_G03_PLANO_CORRECAO_INDEPENDENTE.md).
> - **Documentos relacionados:** [`HUB_FISCAL_POC_ETAPA0_REPORT.md`](HUB_FISCAL_POC_ETAPA0_REPORT.md), [`HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md`](HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md) e [`HUB_FISCAL_AUDITORIA_HUB_ATUAL.md`](HUB_FISCAL_AUDITORIA_HUB_ATUAL.md).
> - **Regra de leitura:** toda regra tributária/legal marcada como "a confirmar" depende do **parecer contábil formal** (Parte 4 do Playbook + §13.2 deste documento). Nada aqui substitui parecer contábil.

---

## 1. Decisões Formais Travadas

### 1.1 DP-FISCAL-001 — Escopo do primeiro lançamento

1. O **primeiro lançamento comercial** do módulo fiscal do PetMi Hub (**Fiscal V1**) incluirá, **em conjunto e indissociavelmente**:
   - **NFS-e Nacional** para serviços; e
   - **NFC-e modelo 65** para operações de varejo elegíveis em São Paulo.
2. **Não** será lançada versão comercial apenas com NFS-e. Se qualquer um dos dois documentos não atingir os critérios de lançamento da §10, o lançamento comercial do Fiscal V1 não ocorre.
3. A **NF-e modelo 55** fica planejada para a **segunda entrega comercial (Fiscal V2)**, priorizada com base nos indicadores reais coletados no piloto (§8).
4. **Diretrizes do Fiscal V1:** infraestrutura fiscal própria; estratégia SP-first; zero dependência **obrigatória** de provedores fiscais externos; foco inicial em Simples Nacional; integração nativa (não intrusiva) com comandas, Caixa, Financeiro e Estoque; comandas mistas (produtos + serviços) com separação automática; emissão, consulta, cancelamento, substituição quando aplicável, contingência e recuperação de falhas; painel centralizado; XML, documentos auxiliares e exportação contábil.

### 1.2 DA-01 (TRAVADA) — PoC 3 no Gate 0 × disponibilidade comercial

- **Decisão travada:** a **PoC 3 (NF-e modelo 55 + devolução `finNFe=4`) permanece como critério obrigatório do Gate 0**.
- **Racional:** comprovar tecnicamente a viabilidade da NF-e 55 (incluindo devolução referenciando NFC-e) **antes** de consolidar a arquitetura fiscal definitiva evita retrabalho estrutural no motor e na modelagem.
- **Distinção formal obrigatória:**
  - **Homologação técnica (Gate 0):** valida viabilidade em ambiente governamental de testes (`tpAmb=2`) para NFS-e, NFC-e e NF-e 55. **Não** libera produto ao cliente.
  - **Disponibilidade comercial (V1 × V2):** no Fiscal V1, **apenas NFS-e + NFC-e** serão disponibilizadas comercialmente; a capacidade `nfe55` fica desabilitada no produto (sem rota, sem UI, sem permissão) até a aprovação do Gate de Lançamento V2 (`GL2`).

### 1.3 Racional e consequências aceitas

- O público do Hub inclui estabelecimentos com **operações mistas** (serviços veterinários/banho e tosa + venda de produtos). Entregar só NFS-e obrigaria o cliente a manter um segundo emissor no balcão.
- NFS-e e NFC-e compartilham a mesma espinha arquitetural (splitter, rateio determinístico, alocação derivada de pagamentos, ciclo fiscal independente, outbox com *fencing* e painel).
- **Trade-off aceito:** cenários que exigem NF-e 55 na V1 são tratados com **pendências fiscais rastreáveis, dossiê para emissão externa e validação rigorosa do documento externo** (§7), sem impedir o registro verdadeiro de operações físicas ou financeiras já ocorridas — respeitando as exceções em que a lei exige documento fiscal prévio à movimentação.

---

## 2. Escopo do Fiscal V1

### 2.1 Dentro do escopo

| Capacidade | NFS-e Nacional | NFC-e 65 (SP) |
|---|---|---|
| Emissão | Sim | Sim |
| Consulta / recuperação de `UNKNOWN` | Sim (`GET /dps/{id42}` + `GET /nfse/{chave}`) | Sim (`NFeConsultaProtocolo4` por chave) |
| Cancelamento | Sim (`e101101`) | Sim, dentro do prazo (`110111`; prazo a confirmar — Playbook cita 30 min) |
| Substituição | Sim (`e105102`) | Sim, quando aplicável (`110112`, após contingência `tpEmis=9`) |
| Contingência | Reenvio idempotente dos mesmos bytes | Sim (`tpEmis=9` + transmissão posterior) |
| Inutilização | N/A | Sim (lacunas de numeração, com confirmação humana) |
| Documento auxiliar | DANFSe v2 (corrigido para leiaute vigente) | DANFC-e 80 mm + QR Code |
| XML / eventos / exportação contábil | Sim | Sim |
| Painel centralizado + Conciliação | Sim | Sim |

### 2.2 Fora do escopo da V1

NF-e modelo 55 (qualquer finalidade: venda B2B, devolução `finNFe=4`, complementar, ajuste, transferência, remessa, entrada própria), CC-e, estabelecimentos fora de SP, Lucro Presumido/Real em município não aderente ao Emissor Nacional, provedores fiscais externos, MDF-e/CT-e e qualquer emissão em produção antes do **Gate de Produção Piloto (`GP`)**.

### 2.3 Elegibilidade

- **Emitente:** `emitter.uf = 'SP'`, Simples Nacional (ME/EPP; MEI conforme matriz 3.1 do Playbook), onboarding fiscal concluído (§6.I), certificado A1 válido, credenciamento SEFAZ-SP/CNC e (NFC-e) IE ativa + CSC de produção.
- **NFC-e elegível:** venda presencial a **consumidor final** (CPF opcional) em SP. Inelegível (exige NF-e → fora da V1): destinatário PJ contribuinte que exija NF-e, operação interestadual/não presencial fora de SP e demais hipóteses a confirmar em `Q-V1-07`.
- **Classificação por item:** cada item precisa de perfil fiscal versionado (`service` | `goods` | consumo clínico integrado ao serviço). Item sem perfil bloqueia **apenas a emissão do grupo fiscal**, nunca o fechamento financeiro ou operacional.

---

## 3. Roadmap

> Sequencial por **gate**, sem datas comprometidas. Marcos de calendário regulatórios já registrados na Etapa 0: `PL_010h` em produção `14/12/2026`; IBS/CBS NFS-e `01/01/2027`; obrigatoriedade IBS/CBS Simples em NF-e/NFC-e `01/03/2027`.

```text
Etapa 0 (PoCs 1, 2, 3 + Contábil + mTLS Linux) ──► [GATE 0 — FECHADO] ──► Etapa 1 (Fundações)
   ──► Etapa 2 (Domínio/Painel/Onboarding) ──► Etapa 3 (Homologação Integrada) ──► [GP]
   ──► Etapa 4 (Piloto SP + Indicadores NF-e) ──► [GL1] ──► Fiscal V1 (NFS-e + NFC-e) GA
                                                                │
                                            (priorizada pelos indicadores do piloto)
                                                                ▼
                                                 Fiscal V2 (NF-e 55 comercial) ──► [GL2]
```

| Etapa | Objetivo | Entrada | Saída | Status |
|---|---|---|---|---|
| **0 — Viabilidade e governança** | PoCs 1, 2 e 3 `--live`, parecer contábil, mTLS Linux, auditoria do Hub atual | — | Gate 0 `GO` | **Em andamento.** PoC 1 `PASS`; auditoria somente leitura concluída; PoC 2/3 `BLOCKED`; parecer contábil e mTLS Linux `PENDENTES` |
| **Gate 0** | Homologação técnica e governança (inclui PoC 3 — `DA-01`) | 6 critérios do Playbook 3.3 | `GO` / `NO-GO` | **FECHADO** |
| **1 — Fundações** | `ADR_HUB_FISCAL.md`; `packages/fiscal-engine` (ESM, Node ≥ 22.12); `fiscal_emitters`; perfis fiscais versionados; outbox com *fencing*; cofre A1; tabela de vigência de schemas; adapter `GET /dps/{id42}`; onboarding por emitente | Gate 0 `GO` + ADR + autorização explícita | Motor + onboarding testados em `--sim` e `tpAmb=2` | Não iniciada |
| **2 — Integração de domínio** | Obrigações/snapshots imutáveis; splitter + rateio determinístico (§5); painel + Conciliação; dossiê/validação de documento externo (§7); exportação contábil; RBAC `hub.fiscal.*` | Etapa 1 | Fluxos ponta a ponta em staging | Não iniciada |
| **3 — Homologação integrada** | Cenários C1–C10, invariantes I1–I7, auditoria de não mutação do Financeiro/Estoque em staging (`tpAmb=2`) | Etapa 2 | Evidências N2 (§10) | Não iniciada |
| **Gate de Produção Piloto (`GP`)** | Autorizar ativação controlada de `tpAmb=1` **somente** para Parceiros Fundadores | Critérios N3 (§10) | Autorização formal escrita | Não iniciado |
| **4 — Piloto fechado SP** | Operação real + coleta dos 6 indicadores de priorização da NF-e 55 (§8) | `GP` | Relatório + métricas do piloto | Não iniciada |
| **Gate de Lançamento V1 (`GL1`)** | Disponibilidade comercial do Fiscal V1 (NFS-e + NFC-e) | Critérios N4 (§10) | GA Fiscal V1 | Não iniciado |
| **Fiscal V2 / `GL2`** | Disponibilidade comercial da NF-e 55 (devolução `finNFe=4`, B2B, CC-e, etc.) | `GL1` + priorização por indicadores + critérios N5 | GA Fiscal V2 | Planejada |
| **Pós-MVP / pós-V1+** | Capacidades fora do lançamento comercial inicial (ex.: **Portal do Contador**, §14) | `GL1` (mínimo) + decisão de produto explícita | Documentado; **não** implementado | Backlog |

---

## 4. Arquitetura — Eixos Independentes, Invariantes e Cenários Críticos

> Conceitual e **não vinculante** até o `ADR_HUB_FISCAL.md`. Nenhuma tabela ou migration é criada agora.

### 4.1 Quatro dimensões independentes

| Dimensão | Fonte da verdade | Quem escreve | Regra de isolamento |
|---|---|---|---|
| **Operacional** (comanda, atendimento, devolução física) | `hub_comandas`, `hub_comanda_items`, `hub_product_return_events` | Módulos operacionais | Limitação fiscal nunca bloqueia registrar fato físico já ocorrido (salvo exigência legal prévia ao trânsito — §7.1) |
| **Estoque** | `hub_inventory_*`, `hub_stock_movements` | Módulo Estoque | Fiscal apenas lê e referencia; registrar documento externo **nunca** movimenta estoque |
| **Financeiro** (receita, recebível, pagamento, estorno, caixa) | `hub_receivables`, `hub_receivable_lines`, `hub_payments`, `hub_financial_adjustments`, `hub_cash_*` | Módulo Financeiro / Caixa **unicamente** | Fiscal **nunca** escreve nessas tabelas nem cria pagamentos/recebíveis paralelos |
| **Fiscal** (obrigações, snapshots, documentos, eventos, pendências) | `fiscal_*` | Módulo Fiscal **unicamente** | Cada documento possui ciclo de vida próprio, independente do financeiro |

### 4.2 Princípios invariantes

- **P1 — Financeiro como única fonte de verdade:** o módulo fiscal **nunca** cria, altera ou duplica registros de receita, recebível, pagamento, ajuste, caixa ou estoque.
- **P2 — Sem efeitos automáticos cruzados:** estorno financeiro, cancelamento de comanda ou devolução física **jamais** cancelam documento fiscal automaticamente; abrem pendência fiscal (`fiscal_pending_action`) para decisão humana.
- **P3 — Ciclos independentes por documento:** NFS-e e NFC-e da mesma comanda têm estados, tentativas, prazos e eventos independentes.
- **P4 — Imutabilidade documental e de snapshot:** XML autorizado e snapshot fiscal (`fiscal_allocation_snapshots`) nunca são editados. Nova emissão ou correção cria novo registro vinculado ao anterior (`supersedes_document_id` / `supersedes_snapshot_id`).
- **P5 — Receita ≠ documento fiscal:** relatórios gerenciais e DRE continuam lendo o ledger financeiro; o fiscal é camada de conformidade.
- **P6 — Persistir antes de enviar; `UNKNOWN` nunca gera nova identidade:** XML assinado + `nDPS`/`nNF` gravados com trava e *fencing* antes da rede; em `UNKNOWN`, consulta-se e reenviam-se os mesmos bytes.
- **P7 — Idempotência por obrigação fiscal:** reprocessamento da mesma comanda/obrigação resolve para o mesmo documento vivo.
- **P8 — Falha parcial é estado normal:** "NFS-e autorizada + NFC-e rejeitada" é estado de primeira classe, visível e acionável.
- **P9 — Segredos sob custódia e zero ativação automática:** certificados A1 e CSC por emitente/ambiente em cofre cifrado; nenhum emitente inicia produção automaticamente.
- **P10 — Motor agnóstico a modelo (`nfse | nfce | nfe`):** núcleo preparado para NF-e 55, porém capacidade `nfe55` desabilitada comercialmente na V1.
- **P11 — Regularização externa validada, nunca presumida:** informar uma chave de acesso não regulariza a operação; exige validação documental/semântica (§7.3) e bloqueia emissão duplicada pelo Hub.

### 4.3 Máquina de estados do documento e invariantes testáveis

```text
draft ─► ready ─► signing ─► transmitting ─┬─► authorized ─┬─► cancelled
                                          │               └─► substituted (nova nota vinculada)
                                          ├─► rejected ──► (corrigir → novo ciclo)
                                          ├─► denied          (uso denegado — NFC-e)
                                          ├─► unknown ───► (consulta chave/id42) ─► authorized | rejected | reenvio mesmos bytes
                                          └─► contingency_issued (NFC-e tpEmis=9) ─► authorized | rejected_after_contingency
```

**Invariantes testáveis (I1–I7):**
- **I1:** Para toda linha de comanda `L`, $\sum$ valor fiscal alocado em documentos não cancelados $\le$ valor líquido de `L` (e igual quando `complete`).
- **I2:** Cada `(obrigação, revisão)` tem no máximo **1 documento vivo**.
- **I3:** Nenhuma rotina fiscal escreve em tabelas de receita, recebível, pagamento, ajuste, caixa ou estoque (garantido por teste de contrato e permissão de banco).
- **I4:** Soma dos documentos vivos por grupo = total líquido faturável do grupo ao centavo.
- **I5:** Reprocessamento/retry devolve o mesmo documento (idempotência).
- **I6:** Em `UNKNOWN`, `nDPS`/`nNF` e bytes assinados não mudam até desfecho definitivo.
- **I7:** Somas de recebíveis, pagamentos, ajustes e estoque **antes e depois** de qualquer operação fiscal (incluindo registro de documento externo) são idênticas.

### 4.4 Cenários críticos — comportamento exigido

| # | Cenário | Financeiro / Estoque | Fiscal | Regra / ação |
|---|---|---|---|---|
| **C1** | **NFS-e autorizada e NFC-e rejeitada** na mesma comanda | Inalterados | NFS-e `authorized`; NFC-e `rejected`; status agregado `partial` | Pendência `reemitir_nfce` com `cStat`/`xMotivo`; NFS-e intacta; correção e reenvio da NFC-e sem tocar ledger/estoque |
| **C2** | **Pagamento concluído com emissão fiscal pendente** | `paid` | `pending` / `processing` | Fechamento não espera SEFAZ/SEFIN; fila com backoff + varredura periódica + alerta por SLA |
| **C3** | **Cancelamento parcial** de produtos ou serviços | Ajuste/estorno parcial conforme Financeiro | Documentos fiscais são indivisíveis | Dentro do prazo: cancelar documento inteiro + reemitir novo documento com itens remanescentes (novo snapshot imutável, §5.4). Fora do prazo (NFC-e): **POP-01/POP-02** |
| **C4** | **Estorno financeiro sem cancelamento fiscal** | `refunded` / ajuste | Documento segue `authorized` | **Proibido auto-cancelar.** Abre pendência `estorno_sem_tratamento_fiscal` para decisão humana/contador |
| **C5** | **Resultado desconhecido (`unknown`) após transmissão** | Inalterados | `unknown` | Consulta `GET /dps/{id42}` / `NFeConsultaProtocolo4`; reenvio somente dos mesmos bytes; bloqueia cancelar/reemitir; SLA + **POP-09** |
| **C6** | **Contingência de NFC-e** | Venda normal | `contingency_issued` (`tpEmis=9`) | DANFC-e de contingência + transmissão posterior no prazo; rejeição pós-contingência gera pendência crítica; inutilização sob confirmação |
| **C7** | **Devolução que exige NF-e 55** | Devolução física, estoque e estorno financeiro seguem independentes (§7.1) | NFC-e original `authorized` + pendência `devolucao_requer_nfe` | Hub recusa emitir devolução; gera dossiê; aceita e **valida** NF-e externa (§7.3) sem gerar novas movimentações financeiras ou de estoque |
| **C8** | Tentativa de edição/exclusão de linha já documentada | Fluxo atual permite edição pós-faturamento (**G-03**) | Snapshot imutável preserva o que foi emitido | Bloquear mutação destrutiva de linha com documento vivo (ou exigir cancelamento/substituição prévia; divergência abre pendência crítica) |
| **C9** | Emissão desacoplada do pagamento (`leave_pending`, antecipado, pacote) | Recebível `pending` ou `advance` ou resgate sem recebível (**G-11**) | Temporalidade guiada por política fiscal (§5.6) | Não acoplar gatilho fiscal exclusivamente a `hub_payments`; suportar competência/entrega/venda conforme parecer contábil |
| **C10** | Item sem perfil fiscal ou operação inelegível à NFC-e | Comanda fecha normalmente | Grupo fiscal bloqueado (`attention`) | Pendência `perfil_fiscal_ausente` ou `inelegivel_nfce` (**POP-03/04**) |

---

## 5. Estratégia Determinística de Pagamentos, Descontos e Rateio Fiscal

> **Regra fundamental:** `hub_receivables`, `hub_receivable_lines`, `hub_payments` e `hub_financial_adjustments` permanecem como **única fonte de verdade financeira**. A camada fiscal **não cria** pagamentos artificiais, sub-recebíveis ou ajustes financeiros. Toda distribuição para fins fiscais vive exclusivamente em tabelas derivadas com **snapshot imutável** (`fiscal_allocation_snapshots` e `fiscal_payment_allocations`), referenciando `receivable_id`, `receivable_line_id` e `payment_id`.

### 5.1 Entradas imutáveis do algoritmo (lidas do Financeiro)

No momento em que uma obrigação fiscal é congelada para emissão, a camada fiscal captura um **snapshot imutável** contendo:
- Identidade do emitente (`fiscal_emitter_id`, `unit_id`, `CNPJ`) e timestamp de corte (`snapshot_at`).
- Linhas faturáveis (`receivable_line_id`, `comanda_item_id`, `quantity`, `unit_sale_amount`, `line_total`, `item_discount`, `item_kind`, `origin_type`, `fiscal_profile_version_id`).
- Cabeçalho de cada recebível coberto (`receivable_id`, `original_amount`, `net_amount_at_sale`, `final_amount`, `returned_amount`).
- Pagamentos ativos no corte (`payment_id`, `receivable_id`, `amount`, `payment_method`, `installments`, `tendered_amount`, `change_amount`, `payment_date`, `created_at`, `payment_timing`) — **excluindo** `status = 'reversed'` e desconsiderando `card_fee_amount`/`net_amount` na base fiscal.

### 5.2 Etapa 1 — Distribuição determinística de descontos (item + comanda)

1. **Desconto por item (nível 1):** para cada linha $i$, recupera-se o valor bruto $G_i = \text{round}_2(\text{quantity}_i \times \text{unit\_sale\_amount}_i)$ e o desconto explícito do item $D^{\text{item}}_i = \max(0, \text{round}_2(G_i - \text{line\_total}_i))$ (cruzado com `hub_comanda_items.discount_amount` quando vinculado — trata o gap **G-06**).
2. **Desconto de cabeçalho / comanda (nível 2):** dentro de cada `hub_receivables` $r$, o desconto de cabeçalho já aplicado ao recebível é $D^{\text{hdr}}_r = \max(0, \text{round}_2(\text{original\_amount}_r - \text{net\_amount\_at\_sale}_r))$.
3. **Rateio do desconto de cabeçalho entre linhas de $r$:** aplica-se o **método do maior resto** (mesmo padrão determinístico de `allocateLiquidLineAmounts` em `hubReceivableFinancialBalance.ts:185-238`), usando $L_i = \text{line\_total}_i$ como peso:
   - Calcula-se $N_i$ líquido de cada linha garantindo $\sum_{i \in r} N_i = \text{net\_amount\_at\_sale}_r$ **ao centavo**.
   - **Critério determinístico de desempate para resíduos de centavos:** (1) maior fração residual; (2) maior $L_i$; (3) menor `sort_order`; (4) menor `receivable_line_id` (ordem lexicográfica UUID).
   - O desconto fiscal total da linha $i$ é $D^{\text{total}}_i = \text{round}_2(G_i - N_i) = D^{\text{item}}_i + D^{\text{hdr}}_i$, garantindo $G_i - D^{\text{total}}_i = N_i$ em toda linha e evitando rejeições de validação aritmética na NFC-e (`vProd - vDesc = vNF`).

### 5.3 Etapa 2 — Separação por documento fiscal (comandas mistas)

- Cada linha $i$ é classificada pelo seu perfil fiscal (`service` → grupo NFS-e; `goods` elegível → grupo NFC-e; consumo clínico `encounter_out` → grupo NFS-e conforme `Q9`; `goods` inelegível → pendência externa **POP-03/04**).
- Para cada recebível $r$ e documento fiscal $d \in \{\text{NFS-e}, \text{NFC-e}\}$ com linhas em $r$, define-se a base líquida daquele documento dentro daquele recebível:
  $$V_{r,d} = \sum_{i \in r \cap d} N_i \quad\text{tal que}\quad \sum_{d} V_{r,d} = \text{net\_amount\_at\_sale}_r$$

### 5.4 Etapa 3 — Preservação de vínculos explícitos antes do rateio

Antes de qualquer rateio proporcional, o algoritmo respeita a **hierarquia de vinculação explícita**:

1. **Vínculo explícito pagamento → item/documento** (caso exista no futuro ou via agrupamento homogêneo): aplicado **100%** diretamente ao documento correspondente, reduzindo seu saldo pendente de alocação.
2. **Vínculo explícito pagamento → recebível (`hub_payments.receivable_id`):** hoje, quando o operador usa `grouping: 'by_pet'` ou `'manual'` no checkout, cada pagamento já nasce vinculado a um `receivable_id` específico (`hubComandasController.ts:4170, 4633-4653`).
   - Se o recebível $r$ contém **apenas linhas de um único documento** (ex.: só serviços ou só produtos), **100% dos pagamentos de $r$ vão integralmente para aquele documento — zero rateio**.
3. **Rateio proporcional (somente para o pool compartilhado):** aplica-se **exclusivamente** aos pagamentos cujo `receivable_id` contém simultaneamente linhas de mais de um documento fiscal (recebível misto).

### 5.5 Etapa 4 — Algoritmo determinístico de alocação no pool compartilhado

Para cada recebível misto $r$ com documentos $d_1, \dots, d_k$ (ordenados canonicamente por `model` `['nfse', 'nfce']` → `obligation_id`) e pagamentos ativos (`status = 'posted'`) $p_1, \dots, p_m$ (ordenados canonicamente por `(payment_date ASC, created_at ASC, id ASC)`):

1. **Alocação por pagamento (múltiplos meios):** para cada pagamento $p$ de valor efetivo $A_p = \text{hub\_payments.amount}$:
   - Peso de cada documento $d$ no recebível $r$: $w_{r,d} = V_{r,d} / \text{net\_amount\_at\_sale}_r$.
   - Distribui-se $A_p$ entre os documentos usando **método do maior resto** com o mesmo critério determinístico de desempate (maior fração residual → maior $V_{r,d}$ → ordem canônica do documento), respeitando o teto residual não alocado de cada documento ($\text{cap}_d = V_{r,d} - \text{alocado\_até\_agora}_d$).
   - **Garantia exata:** $\sum_d a_{p,d} = A_p$ para todo pagamento $p$, e quando $\sum_p A_p = \text{net\_amount\_at\_sale}_r$ (recebível quitado), $\sum_p a_{p,d} = V_{r,d}$ **ao centavo** (o último pagamento fecha eventuais resíduos de centavo dentro do $\text{cap}_d$).
2. **Pagamentos parciais:** quando $\sum_p A_p < \text{net\_amount\_at\_sale}_r$ no momento da emissão, cada pagamento já lançado é alocado normalmente e o saldo restante $S_d = V_{r,d} - \sum_p a_{p,d} > 0$ é registrado no snapshot como **saldo a receber / a prazo** (`unpaid_balance`). Pagamentos recebidos **após** a emissão **nunca alteram** o snapshot da nota já autorizada.
3. **Créditos de clientes (`customer_credit`):** entram no pool como pagamento nominal pelo seu `hub_payments.amount`, **sem** abater a base tributável $V_{r,d}$. O código `tPag` correspondente na NFC-e (`05` Crédito Loja × `99` Outros) será travado em `Q-V1-03`.
4. **Taxas de cartão (`card_fee_rate_percent`, `card_fee_amount`, `net_amount`):** **nunca** reduzem $A_p$ nem $V_{r,d}$. O valor fiscal e o `vPag` usam sempre o bruto cobrado do consumidor (`hub_payments.amount`).
5. **Dinheiro e troco (`tendered_amount`, `change_amount`):**
   - O rateio usa sempre $A_p = \text{amount}$ (efetivo).
   - Se o recebível for **100% NFC-e**: envia-se `vPag = tendered_amount` (quando informado) e `vTroco = change_amount` (`vPag - vTroco = amount`).
   - Se o recebível for **misto** (NFS-e + NFC-e) com pagamento em dinheiro com troco: na NFC-e, o valor efetivo alocado ao documento é $a_{p,\text{nfce}}$. O tratamento de `vTroco` em venda mista (`vPag = a_{p,\text{nfce}} + \text{change\_amount}` + `vTroco = change_amount`, ou `vPag = a_{p,\text{nfce}}` + `vTroco = 0` com referência do troco integral no recibo de caixa) fica sujeito à validação técnica+contábil (`Q-V1-03`), preservando sempre a regra estrita da SEFAZ: $\sum vPag - vTroco = vNF$.
6. **Cancelamentos parciais:** quando ocorre cancelamento de documento (dentro do prazo) seguido de reemissão com itens remanescentes, o motor gera um **novo snapshot imutável** (`supersedes_snapshot_id`) considerando apenas as linhas remanescentes e o líquido de pagamentos efetivos (`posted - line_refunds`), preservando integralmente o snapshot do documento cancelado e sem modificar nenhum `hub_payments`.

### 5.6 Requisitos específicos por modelo e temporalidade desacoplada

| Modelo | O que exige de pagamento no XML | Regra de temporalidade (NÃO presume ato do pagamento) |
|---|---|---|
| **NFC-e 65 (SP)** | Bloco `<pag><detPag>` obrigatório com `tPag`, `vPag`, `vTroco` e `<card><tpIntegra>2</tpIntegra></card>` (para cartão/Pix POS), obedecendo $\sum vPag - vTroco = vNF$ (ou `tPag = 90` Sem Pagamento quando aplicável) | Emissão vinculada ao **fato gerador da saída/entrega da mercadoria** (venda balcão paga no ato ou entregue a prazo/`leave_pending`), nunca condicionada obrigatoriamente ao recebimento financeiro. Para venda a prazo, o saldo aberto usa código `tPag` validado em `Q-V1-03`/`Q-V1-04`. |
| **NFS-e Nacional** | DPS/NFS-e **não** possui bloco `detPag` por meio de pagamento; declara base tributável (`vServ`, deduções legais, `totTrib`) e competência (`dCompet`) | Emissão vinculada ao **fato gerador do serviço** (conclusão do atendimento/competência, ou compra/resgate de pacote, ou check-out de hotel, ou fatura de mensalidade `series_invoice`), conforme política parametrizada validada pelo contador no Bloco 4 (`Q11` e `Q-V1-04`). |

---

## 6. Requisitos Obrigatórios para o Lançamento Conjunto NFS-e + NFC-e (`RL`)

> Sem estes requisitos atendidos e evidenciados, o `GL1` não pode ser aprovado.

### A. Motor e conformidade documental
- **RL-A01:** NFS-e Nacional em produção (emissão, consulta, `e101101`, `e105102`, DANFSe corrigido para leiaute vigente — `finNFSe`/`indDest`, `cStat 101`, sem truncamento — e XSD de produção vigente).
- **RL-A02:** NFC-e SP (autorização síncrona, consulta, `110111`, contingência `tpEmis=9` + `110112`, inutilização, DANFC-e 80 mm, QR Code v2/v3, CSC de produção sob custódia).
- **RL-A03:** `PL_010h` / NT 2026.005 (`tpRegimeIBSCBS`, `cAtivSN`, `gTribSN`) e IBS/CBS da NFS-e conforme parecer contábil, **antes de `01/03/2027`** (NFC-e Simples) e `01/01/2027` (NFS-e).
- **RL-A04:** Tabela de vigência de schemas (ambiente × data) + pipeline autônomo `tools/xsd-codegen`.
- **RL-A05:** Validação XSD estrita antes da assinatura e normalização lexical (`TSDec2V2` etc.).
- **RL-A06:** Correção definitiva do contrato `GET /dps/{id42}` e do leitor DANFSe (fork interno ou upstream).
- **RL-A07:** Smoke mTLS validado em container Linux/OpenSSL 3 equivalente ao Railpack (`Node 22.23.5`) contra SEFIN e SEFAZ-SP; `engines.node` ≥ `22.12`.

### B. Resiliência e consistência
- **RL-B01:** Outbox transacional em PostgreSQL com persistência pré-envio, trava exclusiva e *fencing*.
- **RL-B02:** Recuperação de `UNKNOWN` para NFS-e e NFC-e sem gerar nova identidade fiscal.
- **RL-B03:** Contingência NFC-e (`tpEmis=9`), transmissão posterior e reconciliação.
- **RL-B04:** *Retry* com backoff, *dead-letter* → `fiscal_pending_action`, varredura periódica de documentos não finais.
- **RL-B05:** Reserva atômica de numeração/série por `(emitente, modelo, série, ambiente)`; inutilização apenas sob aprovação humana.
- **RL-B06:** *Kill switch* global e por emitente/tenant para emissão em produção.

### C. Domínio e integração (comanda, Caixa, Financeiro, Estoque)
- **RL-C01:** Financeiro permanece como única fonte de verdade (P1/I3/I7); zero criação de registros financeiros derivados.
- **RL-C02:** Splitter de comanda mista com classificação via `(item_kind, origin_type, fiscal_profile)` — tratando explicitamente consumo clínico (`encounter_out`) e `fee` (gap **G-05**).
- **RL-C03:** Algoritmo determinístico de descontos (item + cabeçalho por maior resto) e alocação de pagamentos (§5) com snapshot imutável e vínculo explícito preservado antes do rateio.
- **RL-C04:** Mapeamento `hub_payments.payment_method` → `tPag` (incluindo `customer_credit`, `payment_link`, `other`) e tratamento de `tendered_amount`/`change_amount` validados pelo contador (`Q-V1-03`).
- **RL-C05:** Zero duplicidade de receita, pagamentos, recebíveis e estoque ao emitir múltiplos documentos de uma comanda ou ao registrar documento externo.
- **RL-C06:** Desacoplamento temporal emissão × pagamento (§5.6), cobrindo `leave_pending`, fechamento *overdue* de caixa, pagamento antecipado e pacotes (**G-11**).
- **RL-C07:** Proteção contra mutação destrutiva pós-faturamento em linhas vinculadas a documento vivo (**G-03**).
- **RL-C08:** Perfis fiscais versionados aprovados pelo contador (**G-02**); cadastro de tomador/destinatário com validação de elegibilidade NFC-e (**G-09**).
- **RL-C09:** Independência explícita dos 4 estados em devoluções (física, estoque, estorno, regularização fiscal) e validação em 3 níveis de documentos externos (§7).

### D. Painel centralizado, operação e exportação contábil
- **RL-D01:** Painel centralizado de documentos (filtros por emitente/unidade, modelo, status, período, comanda; timeline de eventos; ações permitidas).
- **RL-D02:** Fila de **Conciliação Fiscal** (pendências com severidade, SLA, dossiê para emissão externa, fluxo de registro/validação de documento externo).
- **RL-D03:** Indicadores de status fiscal parcial/atenção na comanda e no Caixa, sem bloquear registros operacionais/financeiros verdadeiros.
- **RL-D04:** Download de XML autorizado e de eventos, DANFSe/DANFC-e PDF, exportação ZIP contábil (incluindo relatório de pendências e documentos externos validados vs não validados) e retenção de **6 anos** em storage privado cifrado com backup/restauração testados.

### E. Segurança, privacidade e conformidade
- **RL-E01:** Certificados A1 e CSC em cofre cifrado, carregados apenas em memória; zero segredos em log, repo ou ticket.
- **RL-E02:** Isolamento rígido de ambientes (`tpAmb=2` vs `tpAmb=1`) em código, banco e credenciais.
- **RL-E03:** Trilha de auditoria imutável de toda ação fiscal (configuração, ativação, emissão, cancelamento, inutilização, validação externa).
- **RL-E04:** Revisão independente de segurança (*security review*) antes do `GP`.
- **RL-E05:** Parecer contábil formal assinado (7 blocos do Playbook + §13.2), termos de responsabilidade e POPs aprovados.

### F. Qualidade e observabilidade
- **RL-F01:** Todos os cenários C1–C10 e invariantes I1–I7 cobertos por testes automatizados (pirâmide do `hub-dev-loop`).
- **RL-F02:** Métricas, logs sanitizados, alertas e runbooks de incidente publicados + painel dos 6 indicadores de priorização da NF-e 55 (§8).

### I. Processo Obrigatório de Onboarding e Configuração Fiscal por Emitente (`RL-O`)

> **Regra inviolável:** **nenhum estabelecimento inicia emissões reais (`tpAmb=1`) automaticamente.** Cada emitente passa por onboarding formal, validação em homologação e ativação explícita e auditada.

| ID | Requisito obrigatório de onboarding por emitente | Detalhamento / critério de aceite |
|---|---|---|
| **RL-O01** | **Modelagem multi-tenant, multi-unidade e multi-CNPJ** | Entidade `fiscal_emitters` vinculando `(clinic_id, unit_id, cnpj)`. Permite 1 CNPJ atendendo 1 unidade ou múltiplos CNPJs distintos dentro do mesmo tenant, com **restrição explícita para NFC-e**: cada CNPJ/IE habilitado para venda de mercadoria deve operar com segregação clara de estoque (**gap G-04**; vedado misturar inventário fiscal entre CNPJs). |
| **RL-O02** | **Cadastro fiscal completo e validado do emitente** | Razão social, nome fantasia, CNPJ, `IE`, `IM`, regime tributário (`CRT`/`opSimpNac`/`regApTribSN`), `CNAE`, endereço estruturado (`xLgr`, `nro`, `xBairro`, `CEP` 8 dígitos) e `cMun` IBGE conferido contra ADN/RFB (evitando `E0041`). |
| **RL-O03** | **Certificados A1 isolados por titular e finalidade** | Cada certificado A1 fica vinculado exclusivamente ao seu `(CNPJ/CPF titular, finalidade/ambiente)`. Proibido reutilizar certificado de outro CNPJ ou compartilhar credenciais entre homologação e produção; senha e blob cifrados por envelope/KMS. |
| **RL-O04** | **Configurações tributárias por emitente** | Perfis fiscais versionados (`cTribNac`, `cTribMun`, `NBS`, `NCM`, `CEST`, `CFOP`, `CSOSN`, `PIS/COFINS`, `IBS/CBS`) e políticas de temporalidade por emitente, com registro de aprovação pelo responsável/contador. |
| **RL-O05** | **Numeração e séries por estabelecimento e documento** | Sequências independentes e atômicas por `(fiscal_emitter_id, model, environment, serie)`, com séries distintas entre homologação e produção e validação de número inicial no onboarding para evitar colisão com emissor anterior. |
| **RL-O06** | **Permissões granulares (`hub.fiscal.*`)** | Separação explícita de papéis: `hub.fiscal.config` (emitente/perfis/certificado), `hub.fiscal.issue` (emitir/consultar/reenviar), `hub.fiscal.cancel` (cancelar/substituir/inutilizar), `hub.fiscal.reconcile` (pendências/validação externa), `hub.fiscal.export` (XML/ZIP contábil) e `hub.fiscal.activate_prod` (ativação de produção, restrita a papel autorizado). |
| **RL-O07** | **Auditoria de ações fiscais** | Registro imutável de quem executou, quando, em qual emitente/ambiente, payload resumido (sem segredos) e motivo para criação/alteração de emitente, upload/rotação de certificado ou CSC, emissão, cancelamento, inutilização, validação externa e ativação de produção. |
| **RL-O08** | **Validação obrigatória em homologação (`tpAmb=2`)** | Antes da ativação em produção, o emitente deve concluir checklist automatizado em homologação: consulta ADN/convênio, 1 NFS-e (emissão + consulta + cancelamento) e, se elegível a produtos, 1 NFC-e (emissão + leitura QR Code + cancelamento), sem deixar notas pendentes. |
| **RL-O09** | **Ativação explícita e controlada da produção** | Estado do emitente segue máquina de estados: `draft → homologation_ready → homologation_validated → production_enabled` (ou `suspended`). Transição para `production_enabled` exige: checklist completo, CSC de produção cadastrado (se NFC-e), termo de responsabilidade aceito e ação explícita com `hub.fiscal.activate_prod` + dupla confirmação. |
| **RL-O10** | **Monitoramento de vencimento e revogação de certificados** | Alertas proativos de vencimento (30/15/7/1 dias) e verificação periódica de **revogação** (CRL/OCSP quando acessível + detecção imediata de erro TLS/ICP-Brasil de certificado revogado/expirado), suspendendo novas transmissões do emitente afetado com alerta crítico imediato sem derrubar o Caixa. |

---

## 7. Bloqueadores da Ausência da NF-e 55 e Procedimentos Operacionais Seguros

### 7.1 Revisão do significado de "bloqueio" e os 4 estados independentes

> **Princípio revisado:** uma limitação de emissão fiscal do Hub **não pode impedir o registro verdadeiro** de movimentações operacionais ou financeiras que já ocorreram no estabelecimento. O que o Hub bloqueia é a **emissão fiscal indevida** — exceto quando a própria **legislação tributária exige documentação fiscal prévia à movimentação física**.

| Tipo de bloqueio | Quando se aplica | Comportamento do Hub |
|---|---|---|
| **Tipo A — Bloqueio apenas da emissão fiscal (padrão pós-venda)** | Devolução de produto pelo consumidor após prazo da NFC-e, estorno financeiro, erro em NFC-e fora do prazo | **Permite** registrar a devolução física, a movimentação de estoque e o estorno financeiro verdadeiros; **bloqueia** emitir qualquer documento fiscal improvisado; cria pendência fiscal rastreável + dossiê para emissão externa |
| **Tipo B — Bloqueio prévio por exigência legal de documento antes da circulação** | Transferência física entre estabelecimentos de CNPJs distintos, venda/saída interestadual com transporte, devolução de compra a fornecedor em trânsito, remessas físicas | **Exige** documentação fiscal externa válida **antes** de autorizar a saída física no sistema (ou exige confirmação formal de que a NF-e de acompanhamento já foi emitida), pois a lei exige o documento antes do trânsito da mercadoria (a confirmar com contador em `Q-V1-10`) |

**Os 4 estados independentes mantidos separadamente em toda devolução/ajuste:**

1. **`physical_return_status` (Devolução física):** `none | partial | full | unsellable`
2. **`stock_movement_status` (Movimentação de estoque):** `not_applicable | pending_entry | restocked | discarded_unsellable`
3. **`financial_refund_status` (Estorno financeiro):** `none | pending_refund | partial_refund | full_refund | credit_granted`
4. **`fiscal_regularization_status` (Regularização fiscal):** `not_required | pending_external_doc | external_key_recorded | validation_failed | regularized_verified | resolved_accountant_guidance`

### 7.2 Matriz de bloqueadores pela ausência temporária da NF-e 55

| ID | Cenário que exigiria NF-e 55 | Gravidade | Tipo de bloqueio | Mitigação na V1 |
|---|---|---|---|---|
| **B-01** | Devolução (total ou parcial) de mercadoria vendida por NFC-e após o prazo de cancelamento (`finNFe=4`) | **Crítica** | Tipo A | **POP-01** (dossiê + emissão externa + validação em 3 níveis §7.3; estados físicos/estoque/financeiro livres) |
| **B-02** | Devolução parcial de NFC-e dentro ou fora do prazo | Alta | Tipo A | Dentro do prazo: cancelar + reemitir com itens remanescentes; fora do prazo: **POP-01/POP-02** |
| **B-03** | Erro de dados em NFC-e após prazo (sem CC-e) | Média | Tipo A | **POP-06** (orientação do contador; proibido reemitir "por cima") |
| **B-04** | Cliente PJ/contribuinte que exige NF-e | Alta | Tipo A (ou B se entrega com trânsito) | **POP-03** (não emite NFC-e; registra NF-e externa validada; critério de adequação no onboarding) |
| **B-05** | Venda interestadual / fora de SP | Média | Tipo B (circulação interestadual) | **POP-04** (fora do escopo SP-first; emissão externa prévia ao envio) |
| **B-06** | Transferência entre CNPJs distintos e devolução de compra a fornecedor | Média | Tipo B (trânsito de mercadoria) | **POP-05** (exige NF-e externa prévia à movimentação física; hoje o Estoque não tem esses fluxos — auditoria §1.4) |
| **B-07** | Remessas (conserto, consignação, demonstração) e entradas com NF-e própria | Baixa/Média | Tipo B | **POP-05** |
| **B-08** | Devolução de venda faturada em sistema anterior antes da migração para o Hub | Média | Tipo A | **POP-11** (regularização externa sem emitir no Hub) |

### 7.3 Critérios obrigatórios de validação de documento externo

> **Regra inviolável:** uma operação **NÃO** é considerada fiscalmente regularizada (`regularized_verified`) apenas porque o usuário digitou uma chave de acesso de 44 dígitos. Além disso, **registrar ou validar um documento externo NUNCA gera novas movimentações financeiras ou de estoque**.

| Nível | Verificação obrigatória | Critério de aprovação | Se falhar / ausente |
|---|---|---|---|
| **Nível 1 — Estrutural da chave** | Formato 44 dígitos numéricos, dígito verificador (módulo 11), `cUF` compatível, `mod = 55`, `CNPJ` da chave compatível com o emitente/operação, anti-duplicidade (chave não vinculada indevidamente a outra operação incompatível) | Chave estruturalmente válida | Rejeita registro na entrada (`validation_failed`) |
| **Nível 2 — Existência e autorização fiscal** | Upload do **XML autorizado (`nfeProc` com `<protNFe>` + validação estrutural/protocolo)** **OU** verificação via consulta oficial SEFAZ (`NFeConsultaProtocolo4`) confirmando `cStat = 100` (autorizada) e ausência de cancelamento (`110111`) | Documento comprovadamente autorizado pela SEFAZ | Se só a chave foi informada sem XML/consulta: permanece **`external_key_recorded`** (pendência **continua aberta** na Conciliação e no relatório contábil) |
| **Nível 3 — Conferência semântica contra o dossiê** | (1) **Finalidade (`finNFe`) e tipo (`tpNF`):** ex.: `finNFe=4` e `tpNF=0` para devolução de consumidor; `finNFe=1` e `tpNF=1` para venda B2B; (2) **Emitente (`<emit><CNPJ>`):** idêntico ao CNPJ do estabelecimento da operação; (3) **Vínculo com operação original:** `<NFref><refNFe>` contém exatamente a chave da NFC-e original (quando devolução de NFC-e); (4) **Valores:** `vNF` compatível com o valor devolvido/faturado do dossiê (tolerância máxima configurável de centavo de arredondamento); (5) **Itens e quantidades:** conferência de NCM/descrição/quantidade/valor dos itens do XML contra o dossiê da operação | Todos os campos semânticos conferem (ou divergência justificada e aprovada formalmente pelo contador/responsável) | Marca **`validation_failed`** listando exatamente quais campos divergiram; não promove a `regularized_verified` |

### 7.4 Procedimentos operacionais seguros (POP-01 a POP-11 — rascunho até aprovação do contador)

**Práticas proibidas em qualquer POP:** emitir NFC-e/NFS-e negativa, "de ajuste" ou retroativa; usar NFS-e para mercadoria ou NFC-e para serviço; cancelar nota automaticamente em estorno; reemitir manualmente nota em `unknown`; gerar segunda movimentação financeira ou de estoque ao registrar documento externo; trafegar `.pfx`/senha/CSC por chat/e-mail.

- **POP-01 (Devolução após prazo da NFC-e — Tipo A):** o operador registra normalmente devolução física, movimentação de estoque (`sellable`/`unsellable`) e estorno financeiro, cada um com seu estado independente. O Hub bloqueia emissão fiscal de devolução, gera **dossiê completo** (chave NFC-e original, itens, NCM, quantidades, valores líquidos do snapshot, CPF quando houver) e abre pendência `devolucao_requer_nfe`. O estabelecimento/contador emite a NF-e `finNFe=4` externamente e submete chave + XML (ou consulta) no Hub para validação nos 3 níveis (§7.3). Registrar a NF-e externa **não** altera estoque nem financeiro.
- **POP-02 (Devolução parcial de NFC-e — Tipo A):** dentro do prazo: cancelar NFC-e inteira + reemitir com itens remanescentes (novo snapshot imutável, §5.5). Fora do prazo: segue **POP-01** com dossiê dos itens/quantidades devolvidos.
- **POP-03 (Cliente PJ/contribuinte exige NF-e — Tipo A/B):** o Hub não emite NFC-e para o grupo `goods` (serviços da mesma comanda seguem normalmente pela NFS-e), cria pendência `venda_requer_nfe` com dossiê e bloqueia emissão duplicada de NFC-e. O estabelecimento emite NF-e externa e submete à validação (§7.3). Se houver transporte/circulação, a emissão precede a saída física.
- **POP-04 (Venda interestadual / fora de SP — Tipo B):** exige NF-e externa **antes** do despacho físico da mercadoria; validação em 3 níveis no Hub sem duplicar financeiro/estoque.
- **POP-05 (Transferência entre CNPJs, devolução a fornecedor, remessas — Tipo B):** exige NF-e externa **prévia** à movimentação física; chave/XML validados anexados à movimentação quando o fluxo existir no Estoque.
- **POP-06 (Erro de dados em NFC-e fora do prazo — Tipo A):** informa inexistência de CC-e para NFC-e, abre pendência `correcao_nfce_fora_prazo` para orientação formal do contador (`Q-V1-05`). Proibido emitir nova NFC-e "por cima".
- **POP-07 (NFC-e rejeitada/denegada com mercadoria entregue — Tipo A):** venda financeira/estoque mantidos; pendência crítica com `cStat`/`xMotivo`; correção cadastral e reenvio (ou orientação contábil em uso denegado).
- **POP-08 (Indisponibilidade prolongada):** SEFAZ-SP fora → contingência `tpEmis=9`; SEFIN fora → fila idempotente com mesmos bytes; Hub/internet local fora → contingência manual acordada com o contador (`Q-V1-06`), com registro e validação posterior dos documentos externos.
- **POP-09 (`UNKNOWN` além do SLA):** consulta automática periódica (`GET /dps/{id42}` / `NFeConsultaProtocolo4`), bloqueio de cancelar/reemitir, reenvio somente dos mesmos bytes após confirmação de inexistência; divergência escalada à engenharia PetMi.
- **POP-10 (Estorno financeiro sem devolução física, ex.: *chargeback* — Tipo A):** estorno ocorre livremente no Financeiro; documento fiscal permanece `authorized`; pendência `estorno_sem_tratamento_fiscal` resolvida com ciência do contador (`cancelada`, `substituida`, `externa_validada` ou `sem_tratamento` justificado).
- **POP-11 (Cliente migrando de outro sistema — Tipo A):** devoluções de vendas anteriores ao Hub são regularizadas externamente; registro opcional de referência sem criar lançamentos retroativos.

---

## 8. Monitoramento no Piloto e Priorização da NF-e 55 (Sem Limiar Arbitrário)

> **Decisão formal:** **não** será fixado um limiar numérico arbitrário neste momento para antecipar ou atrasar a NF-e 55. A priorização da entrega comercial da NF-e 55 (Fiscal V2) será tomada com base em **evidências reais coletadas durante o piloto com os Parceiros Fundadores**, usando os 6 indicadores obrigatórios abaixo:

| # | Indicador | Definição / Medição | Uso na priorização da NF-e 55 |
|---|---|---|---|
| **M1** | **Devoluções com emissão externa** | Quantidade absoluta, % sobre total de vendas com produto e valor monetário envolvido por emitente/mês | Mede atrito real da principal lacuna do varejo (B-01/B-02) |
| **M2** | **Vendas não elegíveis para NFC-e** | Quantidade e valor de operações bloqueadas por inelegibilidade (segmentado por motivo: PJ contribuinte, interestadual, outros) | Quantifica demanda comercial de vendas B2B/fora de SP (B-04/B-05) |
| **M3** | **Volume de documentos externos** | Total de documentos externos registrados por período, separado em `external_key_recorded`, `validation_failed` e `regularized_verified` | Mede carga operacional real no contador/estabelecimento e taxa de erro no processo externo |
| **M4** | **Pendências fiscais abertas** | Estoque de `fiscal_pending_actions` abertas por tipo (ex.: `devolucao_requer_nfe`, `venda_requer_nfe`) e faixa de aging (`<24h`, `1-3d`, `3-7d`, `>7d`) | Detecta gargalos operacionais acumulados |
| **M5** | **Tempo de regularização** | Mediana (P50) e percentil 90 (P90) entre criação da pendência externa e transição para `regularized_verified` | Mede fricção e risco fiscal de demora na regularização externa |
| **M6** | **Solicitações de clientes relacionadas à NF-e** | Contagem categorizada de pedidos de clientes/prospects/suporte envolvendo NF-e (devolução, B2B, transferência, recusa de onboarding na V1) | Captura demanda comercial e perda de conversão atribuível à ausência da NF-e 55 |

---

## 9. PoC 3 (NF-e 55 + Devolução `finNFe=4`) — Investigação Técnica e Critério do Gate 0

- **Preservada integralmente (conforme `DA-01`):** código em `experiments/fiscal-poc/src/poc3-nfe-sp.ts` (`npm run poc:3:nfe` / `npm run poc:3:nfe:live`), fora dos workspaces de produção, com todas as guardas de segurança (`tpAmb=2`, allowlist de hosts, bloqueio `<tpAmb>1</tpAmb>`, PFX fora do Git).
- **Status atual:** `--sim` **`PASS`**; `--live` **`BLOCKED`** (aguardando Parceiro Fundador SP).
- **Papel no Gate 0:** **obrigatória** para aprovação técnica do Gate 0 (critério 4 do Playbook 3.3), comprovando viabilidade de NF-e normal, **devolução `finNFe=4` referenciando a NFC-e da PoC 2**, CC-e `110110`, cancelamento `110111`, inutilização e DANFE A4 antes de consolidar o `ADR_HUB_FISCAL.md`.
- **Papel comercial:** **não** libera NF-e 55 no Fiscal V1. Entrega comercial ocorre na V2 mediante `GL2`.
- **Execução recomendada:** rodar PoC 2 e PoC 3 na mesma janela com o Parceiro Fundador SP (~85% da stack compartilhada; PoC 3 consome a chave da NFC-e da PoC 2).
- **Extensões opcionais de investigação (sem alterar Gate 0):** devolução parcial `finNFe=4`, devolução anônima × identificada, matriz CFOP/CSOSN pós-parecer contábil, validador de XML/chave externa (que já alimenta a V1!) e espelho `<IBSCBS>` sob `PL_010h`.

---

## 10. Homologação Técnica das PoCs × Critérios de Lançamento Comercial

### 10.1 Níveis de aprovação

| Nível | Gate | Pergunta que responde | Ambiente |
|---|---|---|---|
| **N0** | **Gate 0 (Homologação técnica das PoCs)** | "NFS-e, NFC-e e NF-e 55 são tecnicamente viáveis e governáveis em infraestrutura própria?" | `experiments/fiscal-poc/`; Produção Restrita e Homologação SEFAZ-SP; **zero produção** |
| **N1** | Início da Etapa 1 | "Podemos iniciar a construção do motor e da camada fiscal?" | Gate 0 `GO` + `ADR_HUB_FISCAL.md` aprovado + autorização explícita |
| **N2** | Homologação integrada (Etapa 3) | "O Hub integra comanda, Caixa, Financeiro, Estoque e onboarding sem duplicidade?" | Hub staging + `tpAmb=2` |
| **N3** | **Gate de Produção Piloto (`GP`)** | "É seguro ativar `tpAmb=1` de forma controlada para Parceiros Fundadores?" | Produção controlada por emitente piloto |
| **N4** | **Gate de Lançamento V1 (`GL1`)** | "Podemos disponibilizar comercialmente o Fiscal V1 (NFS-e + NFC-e)?" | Produção, múltiplos tenants |
| **N5** | **Gate de Lançamento V2 (`GL2`)** | "Podemos disponibilizar comercialmente a NF-e 55?" | Produção |

### 10.2 Diferenciação explícita: Homologação técnica (N0) × Disponibilidade comercial (N4/N5)

| Dimensão | Homologação técnica / PoC (N0) | Disponibilidade comercial (N4/N5) |
|---|---|---|
| **Objetivo** | Comprovar viabilidade técnica e reduzir risco arquitetural | Provar operação segura, auditável, suportável e aderente ao negócio |
| **Ambiente** | Produção Restrita / Homologação (`tpAmb=2`); produção proibida | Produção real (`tpAmb=1`) com ativação controlada por emitente |
| **Código** | Harness descartável (`experiments/fiscal-poc/`) | Pacote e integração de produção com testes, observabilidade e RBAC |
| **NF-e 55** | **Incluída** (PoC 3 obrigatória no Gate 0 — `DA-01`) | **Fora da V1 (`GL1`)**; disponível comercialmente apenas em **V2 (`GL2`)** |
| **Parametrização tributária** | Valores placeholder de simulação/teste | Perfis fiscais versionados aprovados pelo contador |
| **Integração de domínio** | Nenhuma (isolada do Financeiro/Caixa/Estoque) | Comanda mista, rateio determinístico, snapshots imutáveis, zero duplicidade |
| **Onboarding e segurança** | Guards do harness | Processo `RL-O01`–`RL-O10`, cofre A1/CSC, revisão de segurança, monitoramento de revogação |
| **Evidência** | Relatório sanitizado, `--sim` e `--live` | Homologação integrada (N2), piloto real (N3→N4), 6 indicadores §8, runbooks |

> **Regra de ouro:** `PASS` de PoC (como a PoC 1 hoje ou a futura PoC 3) comprova **viabilidade técnica**; **jamais** equivale a prontidão ou disponibilidade comercial.

### 10.3 Critérios objetivos por nível

- **N0 — Gate 0 (FECHADO, inalterado):** (1) Etapa 0A `PASS`; (2) PoC 1 `--live` `PASS`; (3) PoC 2 `--live` `BLOCKED`; (4) **PoC 3 `--live` `BLOCKED` (mantida obrigatória — `DA-01`)**; (5) Parecer contábil formal (Parte 4 do Playbook) `PENDENTE`; (6) Smoke mTLS Linux/OpenSSL 3 `PENDENTE`.
- **N2 — Homologação integrada:** C1–C10 automatizados, I1–I7 validados em staging, auditoria de zero mutação no Financeiro/Estoque, E2E filtrado (`-g`) e regressão completa somente no gate com SHA estável (`hub-dev-loop` / `hub-staging-deploy`).
- **N3 — Gate de Produção Piloto (`GP`):** Gate 0 `GO` + N2 aprovado + parecer contábil completo + `RL-O01`–`RL-O10` concluídos para cada emitente piloto + revisão de segurança + *kill switch* testado + autorização formal escrita de `tpAmb=1`.
- **N4 — Gate de Lançamento V1 (`GL1`):** piloto concluído com **zero** documentos duplicados, **zero** divergência financeira/estoque atribuível ao fiscal e **zero** nova identidade gerada em `unknown`; 100% dos `unknown` resolvidos corretamente; contingência NFC-e exercitada e reconciliada; exportação contábil validada pelo contador piloto; retenção/restauração testadas; todos os `RL-A`–`RL-O` cumpridos para NFS-e **e** NFC-e; painel dos 6 indicadores (§8) operacional para decisão da V2.
- **N5 — Gate de Lançamento V2 (`GL2` — NF-e 55):** `GL1` concluído + PoC 3 `PASS` + parecer contábil de devolução/B2B + N2/N3/N4 aplicados à NF-e 55 (incluindo devolução parcial e transição dos POPs 01–05 para emissão nativa).

---

## 11. Resumo da Auditoria Somente Leitura do Hub Atual

A investigação completa com referências exatas de arquivo e linha está em [`HUB_FISCAL_AUDITORIA_HUB_ATUAL.md`](HUB_FISCAL_AUDITORIA_HUB_ATUAL.md). Principais conclusões:

- **Invariantes preservadas:** o Financeiro atual já possui RPCs atômicas maduras (`hub_checkout_comanda_bill`, `hub_post_payment`, `hub_reverse_payment`, `hub_return_receivable_product_lines`), trava canônica `receivable → payments`, unicidade de cobertura de item (`uniq_hub_receivable_lines_comanda_item_cover`), `net_amount_at_sale` congelado, `allocateLiquidLineAmounts` (maior resto) e separação de troco/taxas de cartão. **Não** exige refatoração do Financeiro.
- **Gaps P0 identificados (obrigatório endereçar nas Etapas 1–2):**
  - **G-01:** `clinics`/`units` sem cadastro fiscal (`IE`, `IM`, `CRT`, `cMun`, endereço estruturado) e `units.cnpj` opcional.
  - **G-02:** `hub_service_types` e `hub_inventory_items` sem perfis fiscais.
  - **G-03:** mutação/exclusão pós-faturamento permitida em `hub_receivable_lines` (inclusive recebível `paid`) e edição de `discount_amount` em comanda parcialmente faturada — exige snapshot imutável + guarda fiscal.
  - **G-04:** estoque (`hub_inventory_*`, `hub_stock_movements`) escopado só por `clinic_id` (sem `unit_id`) — impede múltiplos CNPJs compartilharem inventário na NFC-e sem segregação.
  - **G-05:** `item_kind = 'product'` inclui consumo clínico (`encounter_out`) e `item_kind = 'fee'` não tem mapeamento fiscal — splitter precisa usar `(item_kind, origin_type, fiscal_profile)`.
- **Gaps P1 identificados:** perda de `discount_amount` explícito em `hub_receivable_lines` (**G-06**); devolução acoplada e restrita à linha inteira (**G-07**); rateio SQL da devolução sem maior resto (**G-08**); `hub_guardians` sem `cMun`/`IE`/`indIEDest` e `guardian_id` nullable (**G-09**); ausência de dados `detPag`/`card` em `hub_payments` (**G-10**); resgates de pacote sem `hub_receivables` (**G-11**).
- **Gaps P2 identificados:** rollback manual pós-RPC no checkout exige gatilho fiscal estritamente pós-commit (**G-12**); `unit_id` nullable com fallback silencioso (**G-13**); ausência de namespace RBAC `hub.fiscal.*` e de fluxos de transferência/devolução a fornecedor no Estoque (**G-14**).

---

## 12. Restrições Preservadas e Riscos Remanescentes

### 12.1 Restrições preservadas (inalteradas)
- **Gate 0 permanece fechado.** Nenhuma implementação de produção, nenhuma alteração de migration, nenhuma refatoração do Financeiro, Caixa ou Estoque, nenhuma contratação de fornecedores.
- Travas de homologação (`guards.ts`), cofre A1, proibição de CSC de produção na Etapa 0, `experiments/fiscal-poc/out/` fora do Git e sanitização de relatórios permanecem intactos.

### 12.2 Riscos remanescentes consolidados

| Categoria | Risco | Impacto | Mitigação planejada |
|---|---|---|---|
| **Etapa 0 / Gate 0** | Bloqueio das PoCs 2 e 3 `--live` por falta de Parceiro Fundador SP (A1 + IE + CSC homologação) e pendência do smoke mTLS em Linux/OpenSSL 3 | Impede fechamento do Gate 0 e validação real da SEFAZ-SP | Executar sessão conjunta PoC 2 + PoC 3 usando Parte 5 do Playbook + smoke mTLS em imagem Node 22 Linux |
| **Regulatório / Calendário** | Obrigatoriedade IBS/CBS NFS-e (`01/01/2027`) e NFC-e/NF-e Simples (`01/03/2027`, `PL_010h` / NT 2026.005) + defeitos atuais de `@sinete/nfse` (`GET /dps/{id42}`) e `@sinete/da` (`20261124`) | Rejeições em massa ou DANFSe inválido se não atualizados antes do piloto | Fork interno Apache-2.0 com `tools/xsd-codegen`, tabela de vigência e atualização do leitor DANFSe na Etapa 1 |
| **Contábil** | Parecer contábil ainda pendente para os 7 blocos do Playbook + `Q-V1-01`–`Q-V1-10` (especialmente consumo clínico, momento de pacotes/antecipados, `detPag` para crédito/link/troco misto, prazo NFC-e SP e devolução externa) | Parametrização incorreta de tributos ou temporalidade errada | Bloquear Etapa 1/perfis definitivos até parecer formal assinado |
| **Arquitetura do Hub atual** | Gaps P0 da auditoria (**G-01** a **G-05**), em especial edição/exclusão de linhas pós-faturamento (**G-03**) e estoque sem `unit_id` em cenário multi-CNPJ (**G-04**) | Divergência entre documento emitido e ledger, ou contaminação fiscal entre CNPJs | Snapshots imutáveis + guarda de integridade no ADR; restrição de estoque por CNPJ no onboarding (`RL-O01`) |
| **Operacional V1** | Atrito na emissão externa de NF-e 55 em devoluções fora do prazo ou vendas B2B, e risco de operador registrar apenas chave sem XML válido | Pendências acumuladas e exposição fiscal | Dossiê pronto, validação em 3 níveis (§7.3), estados independentes e monitoramento contínuo pelos 6 indicadores (§8) para priorizar a V2 |
| **Devolução parcial** | `hub_return_receivable_product_lines` só devolve linha inteira (**G-07**) e arredonda sem maior resto (**G-08**) | Limitação operacional para devolver fração de uma linha com `qty > 1` e possível drift de R$ 0,01 | Documentar limitação no POP-02, usar snapshot fiscal imutável como base do dossiê e planejar suporte a devolução parcial de quantidade fora da Etapa 0 |

---

## 13. Decisões em Aberto e Questionário Complementar V1

### 13.1 Decisões em aberto remanescentes

| ID | Decisão | Status / Direção |
|---|---|---|
| ~~**DA-01**~~ | ~~PoC 3 no Gate 0 vs GL2~~ | **RESOLVIDA (03/12/2026):** mantida como critério obrigatório do Gate 0 (§1.2) |
| **DA-02** | Tratamento exato de `tPag` para `customer_credit`/`payment_link`/`other` e `vTroco` em recebível misto | Estratégia determinística travada (§5); detalhes fiscais finais dependem de `Q-V1-03` |
| **DA-03** | Política padrão de temporalidade para `leave_pending`, antecipados e pacotes | Aguardar `Q11` + `Q-V1-04` |
| **DA-04** | Pacote XSD da NFS-e em produção vs Produção Restrita (`20261124`) na data do `GP` | Monitorar publicação; manter tabela de vigência (`RL-A04`) |
| **DA-05** | Escopo de MEI e autônomo PF na V1 | Manter matriz 3.1: Simples ME/EPP no núcleo; MEI/PF condicionados a validação |
| ~~**DA-06**~~ | ~~Levantamento do Estoque atual~~ | **CONCLUÍDA (03/12/2026):** auditado em `HUB_FISCAL_AUDITORIA_HUB_ATUAL.md` (gaps **G-04**, **G-05**, **G-07**, **G-14**) |
| ~~**DA-07**~~ | ~~Limiar de antecipação da V2~~ | **RESOLVIDA (03/12/2026):** sem limiar arbitrário; priorização pelos 6 indicadores do piloto (§8) |
| **DA-08** | QR Code NFC-e v2 (CSC) × v3 | Decidir após PoC 2 `--live` |
| **DA-09** | Canal oficial recomendado para emissão externa de NF-e nos POPs | Decidir com o contador (`Q-V1-02`) |

### 13.2 Questionário Complementar V1 (para o contador)

> **Não altera** o critério 5 do Gate 0 (7 blocos da Parte 4 do Playbook). Pode ser enviado junto; respostas necessárias para `GP`/`GL1`.

| ID | Pergunta |
|---|---|
| **Q-V1-01** | Prazo exato de cancelamento da NFC-e em SP (Playbook cita 30 min) e existência/procedimento de cancelamento extemporâneo. |
| **Q-V1-02** | Após o prazo, a NF-e 55 de devolução emitida externamente pelo estabelecimento/contador é o caminho padrão? Há alternativa admitida? Como tratar devolução parcial de quantidade? |
| **Q-V1-03** | Em comanda mista com pagamento único (ou dinheiro com troco), confirmar: (a) rateio proporcional determinístico para `detPag` da NFC-e; (b) tratamento de `vTroco` em recebível misto; (c) mapeamento de `customer_credit`, `payment_link` e `other` para códigos `tPag`. |
| **Q-V1-04** | Momento fiscal correto da NFC-e em venda entregue a prazo (`leave_pending`) e da NFS-e em serviços concluídos e pagos depois ou pagos antecipadamente. |
| **Q-V1-05** | Tratamento de erro de dados em NFC-e fora do prazo (CPF, quantidade, valor), já que não existe CC-e para NFC-e. |
| **Q-V1-06** | Contingência manual quando Hub/internet local estiverem indisponíveis; prazo de transmissão da contingência `tpEmis=9` e conduta em caso de rejeição posterior. |
| **Q-V1-07** | Critérios exatos de elegibilidade da NFC-e (consumidor final com CNPJ, venda a PJ contribuinte, entrega em domicílio, venda fora de SP) e hipóteses de NF-e obrigatória. |
| **Q-V1-08** | Perda, quebra, vencimento e consumo interno de produto: exige documento fiscal ou apenas controle de estoque? |
| **Q-V1-09** | Cuidados de conferência para validar NF-e externa (`finNFe`, `CFOP`, `CSOSN`, `<NFref><refNFe>`, itens e valores) e evitar duplicidade fiscal. |
| **Q-V1-10** | Quais movimentações de estoque exigem NF-e **previamente ao trânsito físico** (transferência entre CNPJs, devolução a fornecedor, remessas) e orientação operacional correspondente. |

---

## 14. Roadmap pós-MVP do Fiscal — Portal do Contador

> **STATUS (06/12/2026):** backlog de produto — **somente documentação**. Não altera escopo V1/V2, Gate 0, migrations, RBAC de produção nem UI do Hub.  
> **Objetivo desta seção:** registrar a capacidade e travar a **compatibilidade arquitetural** com os perfis tributários versionados em desenvolvimento (`fiscal_tax_profiles` / `fiscal_tax_profile_versions`), para que a fundação atual não feche o caminho do portal.

### 14.1 Problema e proposta

Hoje (e na V1), a parametrização tributária (`RL-O04`, `RL-C08`) ocorre **dentro do Hub**, por papéis internos (`hub.fiscal.config` e aprovação pelo responsável/contador). Muitos estabelecimentos dependem de um **contador externo**, que não deve receber acesso pleno ao Hub.

**Portal do Contador** é uma superfície **externa, isolada e de escopo mínimo**, na qual o contador configura e valida informações fiscais de um emitente convidado, sem navegar o restante do produto.

### 14.2 Escopo da primeira entrega do portal (quando priorizado)

| Capacidade | Descrição |
|---|---|
| **Convite externo** | Administrador do estabelecimento gera convite **protegido**, **temporário** e **revogável**, vinculado a um **`fiscal_emitter_id` específico** (e ao `clinic_id` do tenant). |
| **Autenticação leve** | Acesso via token/magic-link (ou equivalente) do convite — **sem** conta completa de staff do Hub e **sem** SSO amplo do tenant. |
| **Permissões granulares do portal** | Escopo estrito ao emitente do convite: ler catálogo fiscal necessário; criar/editar **rascunhos** de perfis, grupos de serviços, vínculos de produtos e demais parâmetros tributários previstos em `RL-O04`. |
| **Rascunho → aprovação → publicação** | Contador trabalha em versões `draft`; publicação de versão tributária exige **fluxo de aprovação** (admin/responsável do estabelecimento e/ou política explícita), alinhado a `approval_status` já modelado. |
| **Auditoria de alterações** | Toda mutação (convite, aceite, edição de rascunho, submissão, aprovação, rejeição, revogação) gera trilha imutável com ator, emitente, timestamp e diff resumido (sem segredos). |

### 14.3 Fora do escopo do portal (invariantes de isolamento)

O contador **não** terá acesso, via portal ou via reuso indevido de sessão Hub, a:

- restante do Hub (agenda, CRM, operação, settings gerais);
- **certificados digitais** / cofre A1 / CSC (`RL-O03`, `ADR-F03`);
- **prontuários** e documentos clínicos;
- **Financeiro**, **Caixa** e ledger;
- **emissão**, cancelamento, inutilização, contingência ou qualquer ação de documento fiscal (`hub.fiscal.issue` / `cancel` / etc.).

O portal é canal de **parametrização e validação tributária**, nunca de operação fiscal ou clínica.

### 14.4 Compatibilidade arquitetural com perfis versionados (obrigatória desde agora)

A fundação atual **já** prevê o ciclo que o portal consumirá. Qualquer evolução de schema/API de perfis deve preservar:

1. **Identidade por emitente:** `fiscal_tax_profiles` escopados a `(clinic_id, fiscal_emitter_id)` — o convite amarra exatamente esse escopo.
2. **Versionamento com estados:** `fiscal_tax_profile_versions.approval_status ∈ {'draft','approved','superseded'}` + vigência (`effective_from` / `effective_until` / `validity_period`) + anti-sobreposição de versões aprovadas.
3. **Publicação ≠ rascunho:** códigos tributários válidos e uso em emissão só após versão `approved` com `has_valid_tax_codes = true` (gate já esboçado na migration `196`).
4. **Rastreio contábil:** campos como `accountant_reference` / `approved_by_user_id` (e, no portal, identidade do convidado) permanecem extensíveis — **não** colapsar aprovação em um único boolean sem histórico.
5. **Links tipados ao catálogo:** `fiscal_catalog_links` (serviço/produto/`fee`) continuam a fonte de vínculo; o portal edita vínculos em rascunho sem inventar FK polimórfica frouxa.
6. **Separação de papéis:** configuração tributária ≠ emissão ≠ custódia de certificado ≠ autorização de produção (`RL-O06`, `RL-O09`). O portal só toca o eixo de configuração/aprovação.

> **Regra para a Etapa 1+ em andamento:** ao implementar UI/API interna de perfis no Hub, preferir as mesmas entidades e o mesmo ciclo `draft → approved`, para que o Portal do Contador seja **outro cliente** do mesmo modelo — não um segundo modelo de parametrização.

### 14.5 Evolução futura (após a primeira entrega do portal)

Fora da primeira entrega e **não** comprometidos:

- acesso **recorrente** do contador (conta estável, sem depender só de convite pontual);
- **exportação contábil** pelo portal (subset de `RL-D04`, somente leitura);
- gestão de **múltiplos estabelecimentos/emitentes** pelo mesmo contador (multi-convite / multi-tenant contábil).

### 14.6 O que **não** fazer agora

- Não criar rotas, UI, migrations ou permissões `hub.fiscal.accountant_portal.*`.
- Não emitir convites, tokens ou e-mails de contador.
- Não relaxar isolamento do cofre, do Financeiro/Caixa ou da emissão “para facilitar o contador”.
- Não substituir o parecer contábil formal do Gate 0 / `GP` por este portal.

### 14.7 Critérios de aceite (rascunho — só quando a fatia for priorizada)

- [ ] Admin gera convite temporário/revogável amarrado a um emitente; contador acessa só aquele escopo.
- [ ] Contador cria/edita versões `draft` de perfis/grupos/vínculos; não publica sozinho sem o fluxo de aprovação definido.
- [ ] Aprovação promove versão `approved` com vigência válida; emissão continua a consumir apenas versões aprovadas.
- [ ] Revogação do convite encerra acesso imediato; rascunhos existentes permanecem auditáveis no Hub.
- [ ] Zero acesso a certificado, prontuário, Financeiro, Caixa ou emissão (testes de contrato/RBAC *fail-closed*).
- [ ] Auditoria completa de convite + mutações + aprovação.
