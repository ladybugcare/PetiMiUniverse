# Autorização Formal de Desenvolvimento — Fundação do Módulo Fiscal (`DEV-FISCAL-001`)

> **STATUS: FATIA 1 CONCLUÍDA · FATIAS 2–4 AUTORIZADAS EM EXECUÇÃO (05/12/2026).**
> **GATE 0 PERMANECE FECHADO.**
> **EMISSÃO EM PRODUÇÃO (`tpAmb=1`) INCONDICIONALMENTE BLOQUEADA.**
> **Próximo marco funcional:** emitir NFS-e de homologação pela UI do PetMi Hub (após aprovação do modelo `195_+` e cofre sintético).

---

## 1. Objeto e Natureza da Autorização

A autorização **`DEV-FISCAL-001`** formaliza a saída da fase exclusivamente investigativa e autoriza o desenvolvimento incremental da **fundação do módulo Fiscal do PetMi Hub** de forma **independente do fechamento do Gate 0**, sob controles estritos de isolamento, governança e *fail-closed*.

Esta autorização fundamenta-se na aprovação de `DP-FISCAL-001`, no travamento de `DA-01`, no `PASS --live` da PoC 1 governamental (NFS-e Nacional em Produção Restrita) e nos achados de [`HUB_FISCAL_AUDITORIA_HUB_ATUAL.md`](HUB_FISCAL_AUDITORIA_HUB_ATUAL.md).

## 2. O Que Está Autorizado (`development` / `staging`)

- Criação de arquitetura modular dentro do monólito existente do Hub:
  - Pacote de contratos puros `packages/fiscal-contracts` (`@petimi/fiscal-contracts`).
  - Pacote interno do motor fiscal `packages/fiscal-engine` (Fatia 2, após validação da Fatia 1).
  - Namespace fiscal no backend `backend/src/modules/hub/fiscal/`.
  - Interface e navegação do módulo Fiscal em `packages/hub-ui/src/pages/fiscal/` e `apps/hub-web/`, oculta por padrão por feature flag independente dos entitlements de plano.
- Permissões granulares `hub.fiscal.*` com travas explícitas contra bypass por `CADMIN`, `is_beta` ou wildcards.
- Contratos de domínio, máquina de estados multidimensional, cobertura fiscal idempotente, motor de elegibilidade multi-CNPJ/multi-unidade, classificador de itens com pendência em ambiguidade e algoritmo exato de rateio em centavos inteiros.
- Testes automatizados de isolamento, segurança *fail-closed*, propriedades financeiras/fiscais e testes simulados (`--sim`).
- Elaboração e refinamento dos ADRs técnicos (`ADR-F01` a `ADR-F05`) e do plano independente de correção do bug financeiro `G-03`.

### Estado atual das fatias (05/12/2026)

| Fatia | Status | Notas |
|---|---|---|
| **1 — Fundação** | **Concluída** | Contratos, feature flag, RBAC, shell UI, testes de isolamento |
| **2 — Motor `packages/fiscal-engine`** | **Concluída (sim)** | NFS-e + NFC-e; `issueNfseHomologationSim` + UI Documentos; PoC intacta |
| **3 — Migrations estruturais** | **Rascunho `195–198` para aprovação** | Pasta `pending_approval_fiscal/` — **não aplicar** até GO de `ADR-F02` |
| **4 — Cofre sintético + outbox** | **Componentes isolados prontos** | Vault AES-GCM + outbox fencing no engine; sem upload real |
| **5 — Integração operacional** | **Não autorizada nesta retomada** | Sem gatilhos Caixa/Comanda; sem alteração Financeiro/Estoque |
| **G-03 Financeiro** | **Implementado em frente independente — validação complementar** | Migration `194_hub_financial_integrity_g03.sql`; Fiscal consome `header_discount_applied` / complementares |

**Numeração de migrations:** `190–193` clínicos/estoque; **`194` = G-03**; fiscais começam em **`195`** (ADR antigo citava `190_+` — obsoleto).

## 3. Preservação Integral do Gate 0 e de `DP-FISCAL-001` / `DA-01`

- **Gate 0 permanece FECHADO:** os 6 critérios definidos em [`HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md`](HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md) §3.3 e [`HUB_FISCAL_POC_ETAPA0_REPORT.md`](HUB_FISCAL_POC_ETAPA0_REPORT.md) §8.3 **não** foram alterados nem relaxados:
  1. Etapa 0A (`PASS`);
  2. PoC 1 `--live` (`PASS`);
  3. PoC 2 `--live` — NFC-e 65 SEFAZ-SP (`BLOCKED` — obrigatória);
  4. **PoC 3 `--live` — NF-e 55 + devolução `finNFe=4` SEFAZ-SP (`BLOCKED` — obrigatória por `DA-01`)**;
  5. Parecer contábil formal assinado (`PENDENTE`);
  6. Smoke mTLS em container Linux/OpenSSL 3 equivalente ao Railpack Node 22 (`PENDENTE`).
- **`DP-FISCAL-001` preservada integralmente:** o primeiro lançamento comercial (**Fiscal V1**) será **conjunto e indissociável de NFS-e Nacional + NFC-e 65 (SP)**. A **NF-e 55** permanece fora da primeira entrega comercial (**Fiscal V2 / `GL2`**).

## 4. Restrições e Bloqueios Absolutos

- **Proibido** ativar emissão em produção (`tpAmb=1`) — inclusive por alteração de variáveis de ambiente nesta fase (bloqueio *fail-closed* incondicional em código).
- **Proibido** disponibilizar a funcionalidade aos clientes reais ou liberar via flag `is_beta` / papel `CADMIN`.
- **Proibido** aplicar migrations estruturais na Fatia 1 ou aplicar qualquer migration fiscal em produção.
- **Proibido** armazenar certificados digitais reais (A1) antes da aprovação formal de segurança (`ADR-F03`).
- **Proibido** alterar comportamentos financeiros existentes, alterar Caixa ou refatorar o Estoque na primeira etapa.
- **Proibido** criar pagamentos, receitas, recebíveis ou movimentações de estoque a partir do Fiscal.
- **Proibido** implementar gatilhos automáticos de emissão no Caixa nesta etapa.
- **Proibido** contratar provedores externos ou alterar os harnesses validados em `experiments/fiscal-poc/`.
- Na **Fatia 1**, o backend expunha **exclusivamente endpoints de fundação e leitura**.
- A partir da **Fatia 2**, há **uma exceção estreita**: `POST /api/hub/fiscal/homologation/nfse/issue-sim` (emissão NFS-e apenas via `@sinete/sefaz-sim` + certificados sintéticos, resultado efêmero, sem persistência `fiscal_*`, sem Fatia 5 e sem `tpAmb=1`).

## 5. Aprovações Exigidas Antes das Próximas Etapas Irreversíveis

1. **Migrations estruturais (`195–198`) e storage privado:** requer aprovação formal do modelo revisado em `ADR-F02` (rascunhos em `backend/database_migrations/petimi_hub/pending_approval_fiscal/`).
2. **Custódia de certificados reais e gestão de KEK:** requer aprovação formal e revisão de segurança de `ADR-F03` (sintéticos já autorizados na Fatia 4 isolada).
3. **Frente financeira `G-03`:** implementação entregue na migration `194`; validação complementar em andamento. Integração fiscal pós-faturamento (`ADR-F04` / Fatia 5) permanece bloqueada.
4. **Integração operacional com Comanda/Caixa/Pacotes (Fatia 5):** **não autorizada** nesta retomada.
5. **Qualquer emissão em produção (`tpAmb=1`):** continua condicionada ao fechamento do **Gate 0 (`GO`)**, homologação integrada (`N2`) e **Gate de Produção Piloto (`GP`)**.

---

## 6. Documentos Relacionados

- ADRs da Fundação e modelo revisado: [`ADR_HUB_FISCAL_FUNDACAO.md`](ADR_HUB_FISCAL_FUNDACAO.md)
- Plano financeiro independente (`G-03`, P0): [`HUB_FINANCEIRO_G03_PLANO_CORRECAO_INDEPENDENTE.md`](HUB_FINANCEIRO_G03_PLANO_CORRECAO_INDEPENDENTE.md)
- Decisão de produto e roadmap V1 (`DP-FISCAL-001`): [`HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md`](HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md)
- Auditoria somente leitura do Hub atual: [`HUB_FISCAL_AUDITORIA_HUB_ATUAL.md`](HUB_FISCAL_AUDITORIA_HUB_ATUAL.md)
- Playbook e governança Etapa 0: [`HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md`](HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md)
- Relatório técnico Etapa 0: [`HUB_FISCAL_POC_ETAPA0_REPORT.md`](HUB_FISCAL_POC_ETAPA0_REPORT.md)
