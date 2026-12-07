# ADRs da Fundação Fiscal do PetMi Hub (`ADR-F01` a `ADR-F06`)

> **STATUS: DOCUMENTO DE ARQUITETURA DA FUNDAÇÃO (`DEV-FISCAL-001` — atualizado 05/12/2026).**
> - **Fatia 1:** concluída (`ADR-F01`).
> - **Fatia 2:** motor + marco UI NFS-e live `PASS` (`ADR-F05`).
> - **Fatia 3:** migrations **`195–200`** aplicadas em development/preprod (GO `ADR-F02`). **Não** em produção. (Numeração `190_+` obsoleta: `190–193` clínicos; `194` = G-03.)
> - **Fatia 4 isolada:** cofre sintético + outbox; upload de certificados reais bloqueado até GO `ADR-F03` + escolha KMS.
> - **Fatia 5 / integração operacional:** não autorizada nesta retomada.
> - **G-03:** frente financeira independente (`194`); validação complementar; isolamento obrigatório.
> - **Comercialização:** `ADR-F06` — Fiscal como add-on; sem cobrança nesta fase.
> - **Gate 0 permanece FECHADO.** Este documento não libera `tpAmb=1`.

---

## ADR-F01 — Monólito Modular, Fronteira de Pacotes e Bloqueios Fail-Closed de Produção

### Decisão
1. **Monólito modular na infraestrutura existente do Hub** (Express/Node.js no Railway `22.x`, PostgreSQL + Storage privado no Supabase, React/Vite em `packages/hub-ui` e `apps/hub-web`). Zero novos microserviços, bancos ou fornecedores.
2. **Separação de responsabilidades em camadas:**
   - `packages/fiscal-contracts` (`@petimi/fiscal-contracts`): contratos puros TypeScript sem dependências de rede/I/O (permissões, máquina de estados multidimensional, cobertura idempotente, elegibilidade, classificador com pendências, aritmética exata em centavos, guardas de endpoints/ambientes e contratos do cofre de certificados). Espelhado no backend em `backend/src/modules/hub/fiscal/contracts/` com teste automatizado de paridade byte-a-byte (mesmo padrão de `hubReportsContractParity.test.ts`, mantendo `backend/tsconfig.json` e o build do Railway inalterados).
   - `packages/fiscal-engine` (Fatia 2): pacote interno ESM (`"type": "module"`, `moduleResolution: "NodeNext"`, `engines.node >= 22.12`) contendo adapters separados por modelo (`nfse`, `nfce`, contratos base `nfe` desabilitados comercialmente), schemas versionados (`nfse/1.01-20261124`, futuro `PL_010h`), normalizador lexical (`TSDec2V2`), adapter `GET /dps/{id42}`, validador XSD pré-assinatura e geradores DANFSe/DANFC-e.
   - `backend/src/modules/hub/fiscal/`: **Fiscal Core** (políticas de acesso *fail-closed*, membership/unit scope, serviços de domínio, outbox worker futuro, auditoria e storage privado).
   - `packages/hub-ui/src/pages/fiscal/` + wiring em `apps/hub-web/`: UI aderente ao Design System do Hub (`DESIGN.md`, `hubTheme.ts`, `HubTabs`), oculta por padrão.
3. **Proteções *fail-closed* em 9 camadas (todas obrigatórias; falha em qualquer camada nega acesso):**
   - **Camada 1 — Ambiente de deployment autorizado:** aceita exclusivamente `'development'`, `'test'` ou `'staging'`. Qualquer ambiente ausente, desconhecido, `'production'`, `'prod'` ou contradição entre `NODE_ENV`, `RAILWAY_ENVIRONMENT_NAME` e `HUB_FISCAL_DEPLOYMENT_ENV` retorna `DENY`.
   - **Camada 2 — Feature flag desligada por padrão:** `HUB_FISCAL_ENABLED` exige exatamente `'true'`. Qualquer ausência, string diferente ou malformada retorna `DENY`. **Completamente independente de `clinic_hub_subscriptions` / `is_beta`.**
   - **Camada 3 — Allowlist explícita sem wildcard:** `HUB_FISCAL_ALLOWED_CLINIC_IDS` aceita exclusivamente lista de UUIDs válidos separados por vírgula. Se estiver vazia, ausente, contiver `'*'`, `'all'` ou qualquer item que não seja UUID válido, a avaliação inteira falha fechada (`DENY`).
   - **Camada 4 — Bloqueio incondicional de produção (`tpAmb=1`) em código:** constante de compilação `FISCAL_PRODUCTION_EMISSION_COMPILED_LOCK = true`. Qualquer variável de ambiente que tente habilitar produção (`HUB_FISCAL_ALLOW_PRODUCTION=true`, `HUB_FISCAL_TP_AMB=1`, etc.) provoca rejeição imediata por contradição de configuração — **não é possível habilitar produção apenas alterando env vars nesta fase**.
   - **Camada 5 — Bloqueio de endpoints governamentais de produção:** allowlist estrita de hosts de homologação/produção restrita + denylist explícita de hosts de produção (`sefin.nfse.gov.br`, `adn.nfse.gov.br`, `nfce.fazenda.sp.gov.br`, `nfe.fazenda.sp.gov.br`).
   - **Camada 6 — Bloqueio comercial de NF-e 55:** `FISCAL_NFE55_COMMERCIAL_COMPILED_LOCK = true` (preserva `DP-FISCAL-001`; tentativa de override via env provoca erro *fail-closed*).
   - **Camada 7 — RBAC explícito sem wildcard:** permissões `hub.fiscal.read`, `hub.fiscal.config`, `hub.fiscal.issue`, `hub.fiscal.cancel`, `hub.fiscal.reconcile`, `hub.fiscal.export`, `hub.fiscal.activate_prod`. `CADMIN`, `is_beta` e permissões wildcard **não** contornam feature flag, allowlist, ambiente nem `hub.fiscal.activate_prod` (listada em `NON_WILDCARD_PERMISSIONS` e ausente em todos os papéis nesta fase).
   - **Camada 8 — Validação de membership ativo e escopo de unidade:** consulta `clinic_users` (`status = 'active'`), valida que `unit_id` pertence a `clinic_id` e está no escopo do usuário (usuário sem `unit.view.all` só acessa sua própria `unit_id`; zero fallback silencioso para `units.is_main`).
   - **Camada 9 — Vínculo explícito unidade → emitente (obrigatório em operações de emissão/configuração por unidade):** ausência de associação temporal ativa em `fiscal_unit_emitters` bloqueia ou abre pendência explícita, sem nunca assumir `clinics.cnpj` ou unidade principal.
4. **Restrição da Fatia 1:** apenas rotas `GET` de fundação e diagnóstico somente leitura (`/api/hub/fiscal/status`, `/api/hub/fiscal/capabilities`, `/api/hub/fiscal/eligibility-preview`). Nenhuma capacidade de transmitir documentos fiscais existe nesta fatia.

---

## ADR-F02 — Modelo de Domínio, Identidade Fiscal, Elegibilidade Multi-CNPJ e Dados Revisados (Aguardando Aprovação para Migrations `195–198`)

> **STATUS DE REVISÃO (05/12/2026):** rascunhos SQL revisados em `pending_approval_fiscal/` (FKs compostas, EXCLUDE gist em vínculos/configs/perfis, RLS fail-closed, snapshots G-03, outbox com fencing, imutabilidade de filhos do snapshot). Pacote formal: [`HUB_FISCAL_FATIA3_REVIEW_PACKAGE.md`](HUB_FISCAL_FATIA3_REVIEW_PACKAGE.md). **Não aplicar** até GO explícito.

### 2.1 Máquina de Estados Multidimensional (Não Unificada)

O ciclo fiscal é modelado por **6 dimensões independentes** (implementadas em `packages/fiscal-contracts/src/states.ts`):

1. **Estado da obrigação fiscal (`obligationStatus`):**
   - `draft` → `awaiting_classification` | `pending_review` | `snapshot_locking` → `snapshot_frozen` → `issuance_in_progress` → `fulfilled` | `partially_fulfilled` | `externally_regularized` | `cancelled` | `superseded`.
   - **Regra crítica (G-03):** a proteção contra mutação destrutiva nas linhas/descontos é adquirida **atomicamente na entrada de `snapshot_locking`** (antes mesmo de congelar o snapshot e muito antes de `signing`/`transmitting`).
2. **Estado jurídico/fiscal do documento (`legalStatus`):**
   - `draft` → `prepared` → `authorized` | `rejected` | `denied` | `contingency_issued` | `externally_validated`; de `authorized`/`contingency_issued` pode evoluir exclusivamente para `cancelled` ou `substituted`.
3. **Estado de processamento e transmissão (`transmissionStatus`):**
   - `not_started` → `queued` → `signing` → `transmitting` → `succeeded` | `failed_transient` | `failed_permanent` | `unknown_outcome` | `contingency_pending_sync`.
4. **Estado dos eventos fiscais (`eventStatus`):**
   - `none` | `cancel_queued` | `cancel_transmitting` | **`cancel_unknown`** | `cancel_authorized` | `cancel_rejected` | `substitute_queued` | `substitute_transmitting` | **`substitute_unknown`** | `substitute_authorized` | `substitute_rejected` | `inutilizacao_queued` | `inutilizacao_authorized` | `inutilizacao_rejected`.
   - **Regra crítica:** `cancel_unknown` e `substitute_unknown` são estados de primeira classe que mantêm trava de mutação e proíbem geração de nova identidade fiscal até reconciliação oficial via consulta.
5. **Disponibilidade de artefatos (`artifacts`):**
   - `signedXml`, `authorizedXml` e `auxPdf` possuem status independentes (`unavailable | available | error`).
6. **Entrega ao cliente (`customerDeliveryStatus`):**
   - `not_applicable | pending | sent | failed | skipped`.

**Invariante inviolável:** falha na geração de PDF (`auxPdf = 'error'`), erro de gravação no storage ou falha na entrega ao cliente (`customerDeliveryStatus = 'failed'`) **jamais** alteram `legalStatus === 'authorized'` para `rejected`, **jamais** reabrem emissão e **jamais** criam nova identidade fiscal.

### 2.2 Identidade Fiscal e Prevenção de Duplicidade Entre Obrigações e Revisões

Para evitar o erro clássico de travar unicidade apenas dentro de uma única `revision_no`, a identidade é decomposta em **6 conceitos distintos**:

1. **Obrigação fiscal (`fiscal_obligations`):** representa o dever fiscal de uma operação real, com `clinic_id`, `unit_id`, `fiscal_emitter_id`, `environment`, `model`, `operation_nature` (`service_execution | retail_sale | package_purchase | package_redemption`), `source_origin` (rastreabilidade de origem: comanda, recebível, painel manual ou job), sem depender do caminho de disparo para deduplicar.
2. **Cobertura fiscal por item/evento tributável (`fiscal_obligation_coverages`):**
   - Cada item ou evento tributável (`taxable_item_kind`: `comanda_item | receivable_line | package_purchase | package_redemption`, `taxable_item_id`) ganha um registro de cobertura vinculado à obrigação e ao `(clinic_id, fiscal_emitter_id, environment, model, operation_nature)`.
   - **Constraint estrutural anti-duplicidade cross-obrigação e cross-revisão:** índice parcial único `UNIQUE (clinic_id, fiscal_emitter_id, environment, model, taxable_item_kind, taxable_item_id) WHERE is_live = true`.
   - **Efeito prático:** se a emissão for solicitada simultaneamente pela comanda, pelo recebível, por ação manual ou por job de varredura — ou por uma nova revisão enquanto a anterior ainda estiver viva ou em `unknown_outcome` — o banco impede duplicidade no nível do item/evento tributável. Somente após cancelamento definitivo (`legalStatus = 'cancelled'`) ou rejeição definitiva (`legalStatus = 'rejected'` sem `unknown_outcome`) a cobertura anterior é encerrada (`is_live = false`) para permitir nova cobertura vinculada (`supersedes_coverage_id`).
3. **Revisão de snapshot (`fiscal_allocation_snapshots`):** imutável no banco via trigger `BEFORE UPDATE OR DELETE` que lança exceção após `frozen_at IS NOT NULL`, vinculada a `obligation_id` + `revision_no` (`UNIQUE (clinic_id, obligation_id, revision_no)`).
4. **Identidade do documento (`fiscal_documents`):**
   - Identidade fiscal única: `UNIQUE (clinic_id, fiscal_emitter_id, environment, model, serie, document_number)` e `UNIQUE (clinic_id, access_key) WHERE access_key IS NOT NULL`.
   - Documento vivo único por obrigação: `UNIQUE (clinic_id, obligation_id) WHERE is_live = true` (onde `is_live = true` cobre todos os estados não terminais, `authorized`, `contingency_issued`, `unknown_outcome`, `cancel_unknown` e `substitute_unknown`).
   - Em `unknown_outcome`, `cancel_unknown` ou `substitute_unknown`, **é proibido** criar novo documento ou incrementar `nDPS`/`nNF`.
5. **Tentativas de transmissão (`fiscal_transmission_attempts`):** append-only por `document_id` / `event_id`, registrando `attempt_no`, `worker_id`, `fencing_token`, HTTP status, desfecho e erro sanitizado.
6. **Eventos de correção e substituições (`fiscal_document_events` + `supersedes_document_id`):** cancelamentos (`e101101`, `110111`), substituições (`e105102`, `110112`) e inutilizações possuem ciclo e `fencing_token` próprios, preservando o vínculo explícito `supersedes_document_id` entre substituta e substituída.

### 2.3 Revisão Estrutural do Modelo de Dados (Checklist Pré-Migration `195–198`)

> Rascunhos preparados em `backend/database_migrations/petimi_hub/pending_approval_fiscal/` (`195` emitentes/vínculos, `196` perfis/links, `197` obrigações/documentos/outbox, `198` cofre). **Não aplicar** até aprovação formal. Evitar conflito com `194_hub_financial_integrity_g03.sql`.

Antes de aprovar e aplicar as migrations locais/staging, o schema proposto incorpora integralmente:

- **FKs compostas por tenant e emitente:** todas as tabelas filhas possuem `clinic_id NOT NULL` e referenciam FKs compostas `(clinic_id, id)` / `(clinic_id, fiscal_emitter_id)` para impedir junções cross-tenant no nível relacional (além de RLS habilitado em todas as tabelas `fiscal_*`).
- **Ownership forte sem FK polimórfica frouxa:** em `fiscal_catalog_links`, substituir `(catalog_entity, catalog_entity_id)` genérico por colunas tipadas mutuamente exclusivas (`hub_service_type_id`, `hub_inventory_item_id`, `fee_kind_code`) com FKs reais `(clinic_id, hub_service_type_id) -> hub_service_types(clinic_id, id)` e `(clinic_id, hub_inventory_item_id) -> hub_inventory_items(clinic_id, id)` e `CHECK` de exatamente um alvo preenchido (`num_nonnulls(...) = 1`).
- **Histórico temporal da associação unidade-emitente (`fiscal_unit_emitters`):** coluna `validity_period tstzrange NOT NULL` (gerada de `effective_from` e `effective_until`) com constraint `EXCLUDE USING gist (clinic_id WITH =, unit_id WITH =, validity_period WITH &&)` (requer extensão `btree_gist`), impedindo períodos sobrepostos para a mesma unidade e preservando auditoria histórica de trocas de CNPJ.
- **Versionamento com vigência (`fiscal_emitter_config_versions` e `fiscal_tax_profile_versions`):** colunas `version_no`, `effective_from`, `effective_until`, `validity_period tstzrange`, `approval_status ('draft' | 'approved' | 'superseded')`, `approved_by_user_id`, `accountant_reference`, com constraint anti-sobreposição para versões aprovadas.
  - **Compatibilidade pós-MVP — Portal do Contador:** este ciclo `draft → approved → superseded` (escopo por `fiscal_emitter_id`, links tipados, auditoria de aprovação) é o contrato que o futuro portal externo reutilizará; ver §14 de [`HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md`](HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md). **Não** implementar o portal nesta fundação; **não** colapsar o modelo de versões/aprovação em atalho que impeça rascunho externo + publicação governada.
- **Imutabilidade de snapshots no banco:** trigger `trg_fiscal_snapshot_immutable` (`BEFORE UPDATE OR DELETE`) bloqueando alterações em `fiscal_allocation_snapshots`, `fiscal_allocation_snapshot_lines` e `fiscal_payment_allocations` após congelamento.
- **Separação entre configuração fiscal e autorização efetiva de produção:**
  - `fiscal_emitters.onboarding_status` rastreia somente prontidão cadastral/homologação (`draft | homologation_ready | homologation_validated | suspended`).
  - A liberação efetiva de `tpAmb=1` (após Gate `GP`) vive em tabela separada `fiscal_production_authorizations` (`clinic_id`, `fiscal_emitter_id`, `gate_gp_reference`, `terms_version`, `authorized_by_user_id`, `second_approver_user_id`, `authorized_at`, `revoked_at`, `status`), exigindo ainda o desbloqueio de código e kill switch ativo.
- **Política de retenção documental configurável (`fiscal_document_artifacts`):** armazena `storage_bucket` (`hub-fiscal-documents`, `public: false`), `storage_path`, `sha256_hex`, `retention_policy_code`, `retention_years` (configurável conforme legislação confirmada pelo contador, padrão inicial parametrizado em 6 anos), `retain_until` e `legal_hold_until`.

### 2.4 Elegibilidade Multi-CNPJ e Múltiplas Unidades (G-04)

- **Regra revisada:** uma clínica com múltiplas unidades e apenas 1 CNPJ cadastrado **NÃO** é automaticamente marcada como `eligible` para NFC-e.
- A avaliação (`evaluateNfceEligibility` em `packages/fiscal-contracts/src/eligibility.ts`) exige comprovação explícita de:
  1. `uf === 'SP'`;
  2. Vínculo temporal explícito `unitId -> fiscalEmitterId` (zero fallback);
  3. Estabelecimento fiscal real validado (CNPJ, IE ativa, endereço estruturado e `cMun` IBGE conferidos);
  4. Localização operacional compatível com o estabelecimento fiscal cadastrado (endereço/município da unidade vs emitente);
  5. Credenciais de NFC-e (CSC de homologação/produção isolado por ambiente) e parâmetros fiscais autorizados;
  6. Segregação comprovada do estoque comercializado em relação ao estabelecimento fiscal responsável.
- **Resultados possíveis:**
  - `blocked`: múltiplos estabelecimentos fiscais / CNPJs ou IEs distintas (mesmo compartilhando os 8 primeiros dígitos da raiz do CNPJ!) operando sobre estoque compartilhado por `clinic_id`, UF diferente de SP, ausência de IE ou vínculo inválido.
  - `requires_review`: clínica multi-unidade com 1 CNPJ sem comprovação formal de estabelecimento único / localização / estoque, ou ausência de cadastro fiscal/vínculo de unidade/parâmetros autorizados.
  - `eligible`: somente quando todos os requisitos acima estiverem comprovados e aprovados.
- **Caminho de evolução pós-V1:** introduzir `unit_id`/`fiscal_emitter_id` em `hub_inventory_lots` e `hub_stock_movements` + fluxos de transferência inter-estabelecimento com NF-e 55 (fora do escopo desta etapa).

### 2.5 Rateio e Arredondamentos — Aritmética Exata em Centavos Inteiros

- **Sem tolerância genérica de R$ 0,01 como solução definitiva:** todos os cálculos fiscais de rateio de descontos e alocação de pagamentos operam exclusivamente em **centavos inteiros (`Cents`, validados com `Number.isSafeInteger`)**, com conservação exata (`drift === 0`).
- Divergências originadas do arredondamento legado em SQL da devolução (`hub_return_receivable_product_lines`, G-08) são sinalizadas como discrepância explícita para revisão/auditoria, nunca silenciosamente mascaradas por uma tolerância genérica.
- Regras tributárias ainda dependentes do parecer contábil (`customer_credit`, `payment_link`, `other`, `vTroco` em venda mista, consumo clínico `encounter_out`, `fee` e temporalidade de pacotes) são representadas nos contratos com `ruleStatus: 'pending_accountant_approval'` — nunca como regra definitiva aprovada.

---

## ADR-F03 — Infraestrutura de Custódia de Certificados (Desacoplada do Domínio Fiscal — Aprovação Obrigatória Antes de Armazenar Certificados Reais)

> **STATUS (05/12/2026):** abstração **provider-agnostic** mantida. **Provedor preferencial (produto):** **Google Cloud KMS**, com **KEK por emitente e ambiente** (`kek_key_id` versionado por `(tenant/clinic, fiscal_emitter_id|owner, purpose, environment)`). Schema `198` + cofre **somente sintético** no engine. **RESTRIÇÃO:** nenhum certificado real persistido antes do GO deste ADR. Homologação: PFX **efêmero** via path/env. **Não contratar nem configurar** GCP KMS nesta fase — preferência documentada apenas. GO de custódia real + provisionamento KMS = pré-requisito antes de Parceiros Fundadores.

### 3.1 Desacoplamento para Reutilização Futura (Assinatura Veterinária)

A infraestrutura de custódia nasce como um componente transversal de segurança (**Certificate Vault** — tabelas `security_certificate_vault` e `security_certificate_audit_events`), **não** acoplada às regras tributárias do Fiscal:
- `owner_kind`: `'fiscal_emitter' | 'veterinary_professional'`
- `purpose`: `'fiscal_emission_homolog' | 'fiscal_emission_prod' | 'vet_document_signature'`
- **Isolamento estrito:** um certificado com `purpose = 'vet_document_signature'` (e-CPF A1 do médico veterinário) **nunca** pode ser recuperado pelo serviço fiscal, e um certificado `fiscal_emission_*` (e-CNPJ A1 do estabelecimento) **nunca** pode assinar documentos clínicos pessoais. Identidade, autorização, RBAC e finalidade são completamente segregados.

### 3.2 Modelo Criptográfico (Envelope Encryption) — contrato estável

Independente do provedor de KEK:

- **Cifra de dados (DEK):** `AES-256-GCM` com DEK aleatória de 256 bits gerada por operação/segredo.
- **Nonce exclusivo por operação:** IV aleatório de 96 bits (`12 bytes`); proibido reutilizar `(DEK, nonce)`.
- **Persistência:** `nonce_b64`, `auth_tag_b64`, `ciphertext_b64`, `crypto_version` (`v1_aes_256_gcm_envelope`), `kek_key_id`.
- **AAD canônico:** `tenant_id`, `owner_kind`, `owner_id`, `purpose`, `environment`, `secret_type` (`pfx | pfx_password | csc_token`).
- **Interface `KekProvider` (provider-agnostic):** `wrapDek(dek, kekKeyId?) → wrapped`, `unwrapDek(wrapped, kekKeyId) → dek`, `rotate(fromKeyId, toKeyId)` para re-envelope em background sem reupload do `.pfx`. Implementações futuras: `GcpKmsKekProvider` (preferencial), `AwsKmsKekProvider`, `RailwaySecretKekProvider`.
- **Granularidade de KEK (preferencial GCP):** uma KEK lógica por **emitente × ambiente** (`homologation` | `production`), com `kek_key_id` estável no envelope; rotação cria novo `kek_key_id` e re-envelope das DEKs sem reupload do `.pfx`. AAD continua vinculando `tenant_id` + `owner_id` + `purpose` + `environment`.
- A KEK **nunca** reside no Postgres Supabase nem é exposta a rotas HTTP/UI; apenas o worker assinador consome `KekProvider`.

### 3.3 Matriz comparativa de KEK/KMS

| Critério | **A — AWS KMS** | **B — GCP Cloud KMS (preferencial)** | **C — KEK em secret do Railway** |
|---|---|---|---|
| **Custo** | Por chave + requisições API; previsível em escala piloto | Similar (por chave + ops); alinhado à preferência de produto | Sem custo de KMS; custo operacional de rotação/auditoria manual |
| **Isolamento** | IAM por key + policy; CMK dedicada ao worker | IAM/roles; CMEK; **KEK por emitente×ambiente** via key ring/labels | Isolamento por processo/env; sem auditoria criptográfica nativa de wrap |
| **Rotação** | Nativa (`kek_key_id` + re-envelope) | Nativa (versões de chave) + re-envelope por emitente | Manual: novo secret + job de re-envelope; maior risco operacional |
| **Recuperação / escrow** | Multi-região / replica keys; backup de política IAM | Multi-região / key versions; IAM audit | Escrow operacional do secret (procedimento humano); SPOF se único secret |
| **Backups / PITR** | Crypto-shredding efetivo ao destruir CMK | Idem | Wipe de blobs + destruição do secret; backups antigos do PG ainda decifraveis enquanto o secret existir |
| **Impacto ADR-F01** | Exceção explícita a “zero novos fornecedores” só para KMS | Exceção explícita só para KMS (preferencial) | Compatível com ADR-F01 (sem novo fornecedor); menor maturidade de custódia |

**Decisão de produto (05/12/2026):** **GCP Cloud KMS é o provedor preferencial**, com KEK por emitente e ambiente, mantendo a abstração `KekProvider`. **Não contratar nem provisionar** nesta fase. Implementação atual = cofre **sintético** + `InMemoryKekProvider`. GO de segurança + provisionamento GCP = gate antes de Parceiros Fundadores. Testes governamentais continuam com **A1 efêmero local**.

### 3.4 Ciclo de Vida, Ownership, Logs e Backups

- **Estados:** `pending_validation` → `active` | `rejected`; `active` → `expiring` | `superseded` | `revoked` | `expired` | `logically_deleted`; etc. (inalterados).
- **Ownership:** validação X.509 / ICP-Brasil em memória efêmera; CNPJ/CPF do titular = `owner_id`.
- **Sem download** de `.pfx`, chave privada, senha ou CSC — só metadados públicos.
- **Wipe** imediato do `secret_blob` em `logically_deleted`; crypto-shredding via rotação/destruição da KEK para backups/PITR.
- **CI/dev:** exclusivamente certificados **sintéticos** autoassinados.

---

## ADR-F04 — Proteção Pós-Faturamento (`G-03`) e Frente Financeira Independente

- A investigação detalhada das mutações em recebíveis pagos (`postHubFinanceReceivableProductLine`, `deleteHubFinanceReceivableProductLine`, `deleteHubFinanceReceivableServiceLine`, `patchHubComanda`) confirmou um **bug financeiro P0 independente do Fiscal**.
- Conforme diretriz de não misturar correção financeira com implementação fiscal, o plano completo (caminhos de escrita, permissões, concorrência, classificação bug × fluxo legítimo, testes de regressão e auditoria SQL somente leitura de histórico) foi isolado em [`HUB_FINANCEIRO_G03_PLANO_CORRECAO_INDEPENDENTE.md`](HUB_FINANCEIRO_G03_PLANO_CORRECAO_INDEPENDENTE.md).
- Na integração fiscal futura (Fatia 5, após aprovação de `ADR-F04`), o `FiscalImmutabilityGuard` adquirirá lock atômico na ordem canônica `receivable -> fiscal_obligation` **antes de entrar em `snapshot_locking`** e protegerá todos os estados ativos (`snapshot_locking`, `snapshot_frozen`, `issuance_in_progress`, `authorized`, `contingency_issued`, `unknown_outcome`, `cancel_unknown`, `substitute_unknown`).

---

## ADR-F05 — Motor Fiscal (`packages/fiscal-engine`) e Outbox Transacional em PostgreSQL

- **Outbox durável em PostgreSQL (`fiscal_outbox_jobs`):** `SELECT ... FOR UPDATE SKIP LOCKED`, `lease_expires_at`, `fencing_token` monotônico e `idempotency_key`, sem introduzir Redis/BullMQ ou microserviços. Runner acionável via endpoint interno autenticado com `CRON_SECRET` (mesmo padrão existente no backend do Hub).
- **Protocolo identidade-antes-HTTP:** na mesma transação — (1) reservar `serie`/`document_number` (e `dps_id` quando NFS-e), (2) inserir `fiscal_documents` em estado preparado/`is_live`, (3) inserir `fiscal_outbox_jobs` — **só então** permitir transporte. Reinício do worker recupera `pending`/`leased` expirado; `unknown_outcome` enfileira `recover_unknown` sem nova numeração. Contratos/testes: `InMemoryDurableOutboxStore` em `@petimi/fiscal-engine/outbox` (adapter SQL após aplicação de `197`).
- **Fatia 2 (`packages/fiscal-engine`):** evoluirá com segurança os componentes validados da PoC 1 (sem alterar `experiments/fiscal-poc/`):
  - NFS-e Nacional: schema `1.01-20261124`, normalizador `TSDec2V2`, adapter `GET /dps/{id42}`, assinatura/validação XSD pré-envio, recuperação de `UNKNOWN`, consulta, substituição `e105102`, cancelamento `e101101` e correção do leitor DANFSe (`finNFSe`/`indDest`, `cStat 101`, sem truncamento).
  - NFC-e 65 (SP): contratos, builder, validação, contingência `tpEmis=9`, eventos `110111`/`110112`, inutilização, DANFC-e 80mm e testes simulados (`--sim`), mantendo marcação explícita de **não homologada em governo** até conclusão da PoC 2 `--live`.
  - NF-e 55: apenas contratos base e validador de documento externo em 3 níveis (emissão comercial bloqueada na V1; PoC 3 preservada isolada para Gate 0).

---

## ADR-F06 — Comercialização do Fiscal como Add-on (Entitlements Independentes — Sem Cobrança Nesta Fase)

> **STATUS (05/12/2026):** decisão preliminar de produto. Contratos tipados em `@petimi/fiscal-contracts` (`commercial.ts`). **Não** implementa preços, limites definitivos, checkout ou enforcement de franquia. Gate 0 FECHADO.
>
> Catálogo comercial de Extensões do Hub (Fiscal = Extensão “Fiscal”): [`COMMERCIAL_MODEL.md`](./COMMERCIAL_MODEL.md).

### 6.1 Decisão de produto

O módulo Fiscal do PetMi Hub será comercializado como **add-on**, podendo estar **incluso** em planos superiores. A arquitetura deve suportar futuramente:

1. Contratação **independente** do add-on.
2. Inclusão do Fiscal **por plano**.
3. Franquia mensal de documentos (`monthlyDocumentAllowance`: número ou `null` = não enforçado).
4. Controle de consumo por **clínica** e por **emitente**.
5. Múltiplos emitentes com **entitlement individual**.
6. Comercialização futura do **motor** (`fiscal-engine` / `fiscal-contracts`) como produto independente (fronteira de pacote já desacoplada do Hub).

### 6.2 Quatro controles independentes (AND fail-closed)

Nenhum controle sozinho libera emissão em produção:

| # | Controle | Papel |
|---|---|---|
| 1 | **Feature flag** (`HUB_FISCAL_ENABLED` + allowlist) | Liga módulo em ambientes autorizados |
| 2 | **Entitlement comercial** (`FiscalCommercialGrant`) | Add-on contratado, incluso no plano, ou `internal_dev` |
| 3 | **RBAC** `hub.fiscal.*` | Quem pode ler/configurar/emitir/cancelar |
| 4 | **Autorização governamental** | Gate 0 / Gate GP / `tpAmb` / `fiscal_production_authorizations` |

**Regra absoluta:** a contratação do add-on **jamais** libera automaticamente `tpAmb=1`.

### 6.3 Enforcement nesta fase

- `commercial.enforcement = 'disabled'`; grants de desenvolvimento usam `source: 'internal_dev'` e passam sem quota.
- Status API expõe `commercial: { model: 'addon_ready', enforcement: 'disabled' }` sem preços.
- UI: copy mínima (“add-on / incluso no plano — cobrança futura”); sem checkout.

---

## Matriz Consolidada de Gaps `G-01` a `G-14` (Fonte: `HUB_FISCAL_AUDITORIA_HUB_ATUAL.md`)

### 1. Resolvidos na Fundação (Fatia 1 contratos + Fatia 3 migrations pós-aprovação `ADR-F02`)
- **`G-01` (P0):** cadastro completo de emitentes (`fiscal_emitters`), vínculo temporal `fiscal_unit_emitters` sem sobreposição e configs versionadas.
- **`G-02` (P0):** perfis fiscais versionados (`fiscal_tax_profiles` + `fiscal_tax_profile_versions` + `fiscal_catalog_links` com FKs tipadas) reutilizando catálogos existentes, sem códigos fictícios.
- **`G-05` (P0 — mecanismo):** classificador usando `(item_kind, origin_type, operational_context, fiscal_profile, rule_approval_status)` gerando pendência em ambiguidade ou regra não aprovada.
- **`G-09` (P1):** extensão fiscal 1:1 de tutores (`fiscal_guardian_profiles`: `cMun`, `IE`, `indIEDest`) e validação de elegibilidade NFC-e quando `guardian_id` é nulo ou PJ.
- **`G-13` (P2):** proibição de fallback silencioso para `units.is_main` ou `clinics.cnpj`; exigência de `unit_id` e vínculo temporal explícito.
- **`G-14` (P2 — RBAC):** namespace `hub.fiscal.*` completo em backend e `web-core` com bloqueio de wildcard em `activate_prod`.

### 2. Dependentes da Integração Operacional (Fatia 5 — pós-aprovação `ADR-F04`)
- **`G-03` (P0):** guarda atômica de imutabilidade pós-faturamento desde `snapshot_locking` + frente separada do bug financeiro P0 em recebíveis pagos.
- **`G-06` (P1):** reconstrução e congelamento exato em centavos de desconto de item + cabeçalho no snapshot imutável (validando `vProd - vDesc = vNF` sem dupla aplicação).
- **`G-07` (P1):** preservação dos 4 estados independentes em devoluções (física, estoque, estorno, regularização fiscal); devolução parcial de quantidade fica no backlog de domínio pós-V1 / POP-02.
- **`G-08` (P1):** rateio fiscal exato em centavos (maior resto, drift `0`); sinalização explícita de divergência caso o `round` SQL legado da devolução produza diferença frente ao snapshot, sem aceitar tolerância genérica de R$ 0,01 como solução definitiva.
- **`G-12` (P2):** gatilhos estritamente pós-commit (nunca disparar no meio de `postHubComandaCheckout` antes da confirmação de pagamentos / risco de `rollbackReceivables`).

### 3. Dependentes da Homologação Governamental (Gate 0 — PoCs 2 e 3 + mTLS Linux)
- **`G-10` (P1 — parte protocolo SEFAZ-SP):** validação `--live` de `<pag><detPag>`, `<card><tpIntegra>2</tpIntegra></card>`, QR Code v2/v3 e `PL_010h` (PoC 2), devolução `finNFe=4` (PoC 3) e handshake mTLS em Linux Node 22.

### 4. Dependentes de Parecer Contábil (Parte 4 do Playbook + `Q-V1-01`..`Q-V1-10`)
- **`G-05` (P0 — enquadramento tributário final):** confirmação contábil de consumo clínico `encounter_out` e taxas `fee` (Q9).
- **`G-10` (P1 — mapeamento final `tPag`):** códigos exatos para `customer_credit`, `payment_link`, `other` e tratamento de `vTroco` em venda mista (`Q-V1-03`).
- **`G-11` (P1 — temporalidade fiscal de pacotes e resgates sem recebível):** definição contábil de emissão na compra (`package_purchase`) vs resgate (`package_redemption` com `receivable_ids = []`), além de `leave_pending` e hotel antecipado (`Q11`, `Q-V1-04`).

### 5. Restrição Explícita de Elegibilidade da V1
- **`G-04` (P0):** NFC-e bloqueada em multiestabelecimento/multi-CNPJ (inclusive mesma raiz de CNPJ) com estoque compartilhado por `clinic_id`, e em revisão (`requires_review`) para clínicas multi-unidade com 1 CNPJ sem comprovação completa de estabelecimento/localização/estoque.
- **`G-14` (parte Estoque):** transferências entre CNPJs e devolução a fornecedor seguem fora do Estoque na V1 (tratadas via POP-05 / NF-e externa prévia ao trânsito físico).
