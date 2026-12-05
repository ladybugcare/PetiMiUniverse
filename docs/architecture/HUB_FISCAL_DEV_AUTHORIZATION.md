# Autorização Formal de Desenvolvimento — Fundação do Módulo Fiscal (`DEV-FISCAL-001`)

> **STATUS: FATIA 1 CONCLUÍDA · FATIAS 2–4 EM EXECUÇÃO · MARCO UI NFS-e GOVERNAMENTAL `PASS` (05/12/2026).**
> **GATE 0 PERMANECE FECHADO.** Fatia 5 **BLOQUEADA.** `tpAmb=1` **bloqueado.**
> **Marco aprovado:** primeira NFS-e Nacional (Produção Restrita) emitida pela UI do PetMi Hub — A1 efêmero local, sem vault real.
> **Próximo marco funcional:** substituição `e105102` + validação DANFSe + recuperação consolidada; NFC-e `--sim` na UI; ADR-F03 (matriz KMS) sem custódia real.
> **Comercialização (preliminar):** Fiscal como add-on do Hub — contratos/entitlements preparados; sem cobrança/preços; add-on **nunca** libera produção sozinho.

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
| **2 — Motor `packages/fiscal-engine`** | **Concluída (sim) + live UI NFS-e** | NFS-e sim + live UI; NFC-e draft/`--sim`; PoC harness intacta |
| **3 — Migrations estruturais** | **Aplicadas em development/preprod** | `195–198` + `199` (known) + `200` (RPCs outbox). **Não** em produção |
| **4 — Cofre / outbox** | **Outbox PG + vault sintético** | Custódia A1 real bloqueada até GO ADR-F03/KMS; live = PFX efêmero via env |
| **5 — Integração operacional** | **Não autorizada nesta retomada** | Sem gatilhos Caixa/Comanda; sem alteração Financeiro/Estoque |
| **G-03 Financeiro** | **Implementado em frente independente — validação complementar** | Migration `194`; Fiscal consome `header_discount_applied` / complementares (frente isolada) |
| **Marco UI NFS-e live** | **PASS (05/12/2026)** | Autorização, persistência, reinício, UNKNOWN, downloads, cancel — ver PoC report §5.1.2 |

### Handoff (≤15 linhas) — pós-marco UI

- **Objetivo:** avançar substitute/DANFSe/recovery + telas + NFC-e sim + ADR-F03 matriz + contratos add-on.
- **Travado:** Gate 0 FECHADO · Fatia 5 BLOQUEADA · sem A1 no vault · G-03 isolado · sem cobrança.
- **SHA/branch:** `feat/hub-fiscal-homolog` (este repo).
- **Evidência UI:** documentId `6f0b0d28-…` (sanitizado no PoC report); série/`nDPS` `1/199607`; vault blobs = 0.
- **Não fazer:** `railway up`, `tpAmb=1`, Fatia 5, upload PFX, misturar worktree G-03.

**Numeração de migrations:** `190–193` clínicos/estoque; **`194` = G-03**; fiscais começam em **`195`** (ADR antigo citava `190_+` — obsoleto).

**Worktrees:** Fiscal em `feat/hub-fiscal-homolog` (este repo); G-03 em `feat/hub-g03-validation` → `../PetiMiUniverse-g03`. Pacote de revisão Fatia 3: [`HUB_FISCAL_FATIA3_REVIEW_PACKAGE.md`](HUB_FISCAL_FATIA3_REVIEW_PACKAGE.md).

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
- A partir da **Fatia 2+**, exceções estreitas de homologação (`tpAmb=2` apenas):
  - `POST .../homologation/nfse/issue-sim` — `@sinete/sefaz-sim` + certs sintéticos (efêmero, sem `fiscal_*`).
  - `POST .../homologation/nfse/issue` + consult/recover/cancel/substitute — A1 **efêmero via env** (`HUB_FISCAL_HOMOLOG_PFX_*`, fora do Git); identidade/outbox antes do HTTP; **sem** vault / sem upload na UI.
  - Cadastros (`emitters`, `unit-links`, configs) e leitura de documentos/artefatos persistidos em development.
  - Contratos comerciais de add-on/entitlement (**sem** enforcement de franquia/cobrança nesta fase).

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
