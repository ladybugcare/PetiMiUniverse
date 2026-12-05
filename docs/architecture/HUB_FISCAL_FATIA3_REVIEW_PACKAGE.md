# Pacote de Revisão — Fatia 3 / ADR-F02 + ADR-F03 (DEV-FISCAL-001)

> **STATUS: ADR-F02 GO (05/12/2026) · migrations `195–200` aplicadas em development/preprod · marco UI NFS-e live `PASS`.**  
> **Data:** 05/12/2026  
> **NÃO** aplicar migrations fiscais em **produção**. **NÃO** armazenar certificados reais (ADR-F03 pendente).  
> Gate 0 **FECHADO**. Fatia 5 **BLOQUEADA**. `tpAmb=1` **bloqueado**.

---

## 1. Numeração e isolamento de frentes

| Nº | Arquivo | Domínio | Situação |
|---|---|---|---|
| 190–193 | clínicos / EAN | Clínica / Estoque | Aplicáveis fora do Fiscal |
| **194** | `194_hub_financial_integrity_g03.sql` | **Financeiro G-03** | Frente independente (validação complementar) |
| **195–198** (+199/200) | `petimi_hub/` + espelho `pending_approval_fiscal/` | **Fiscal estrutural** | **Aplicadas em development/preprod** (GO ADR-F02). Vault real ainda bloqueado (ADR-F03). |

Worktrees/branches (anti-stash / anti-perda em deploy):

| Frente | Branch | Worktree | Base |
|---|---|---|---|
| **Fiscal (ativo)** | `feat/hub-fiscal-homolog` | este repositório (`PetiMiUniverse`) | `staging` @ `479fbf90` + WIP revisão |
| **G-03** | `feat/hub-g03-validation` | `../PetiMiUniverse-g03` | `a52ebb73` (G-03 sem montar Fiscal) |
| **Deploy** | `staging` | não checkoutar aqui para WIP | integração/SHA controlado |

Regra: scripts de deploy G-03 **não** devem `git stash` do working tree Fiscal — usar o worktree G-03.

---

## 2. Migrations 195–198 — resumo para revisão

### 195 — Emitentes, vínculo unidade→emitente, configs, auth de produção

- `fiscal_emitters`: `UNIQUE (clinic_id, cnpj)`; `onboarding_status` **não** libera produção.
- `fiscal_unit_emitters`: `tstzrange` + `EXCLUDE USING gist` (anti-sobreposição); FK composta `(clinic_id, fiscal_emitter_id)`; FK `(clinic_id, unit_id) → units(clinic_id, id)`.
- `fiscal_emitter_config_versions`: versionamento + `EXCLUDE` gist para versões **approved** sobrepostas; CSC/série por ambiente.
- `fiscal_production_authorizations`: dual control (`authorized_by ≠ second_approver`); tabela vazia na fundação.
- **RLS:** `ENABLE` fail-closed (sem policies para anon/authenticated; `service_role` bypassa).

### 196 — Perfis fiscais e links tipados

- `fiscal_tax_profiles` / `_versions`: códigos só com `approval_status=approved` ∧ `has_valid_tax_codes=true`.
- `EXCLUDE` gist anti-sobreposição em versões aprovadas.
- `fiscal_catalog_links`: exatamente um alvo (`num_nonnulls = 1`); FKs tipadas a `hub_service_types` / `hub_inventory_items` (pré-cria `UNIQUE (clinic_id, id)` se ausente).
- `fiscal_guardian_profiles`: extensão 1:1 de tutores (G-09).
- **RLS:** fail-closed.

### 197 — Obrigações, coberturas, snapshots, documentos, outbox

- **Anti-duplicidade:** `uniq_fiscal_coverage_live_item` + fingerprint com unknown.
- **Identidade documento:** `UNIQUE (clinic_id, emitter, env, model, serie, document_number)`; access_key; um `is_live` por obrigação.
- **Snapshots G-03:** `header_discount_applied_cents`, `net_amount_at_sale_cents`, conservação em centavos; `parent_receivable_id` / `complementary_of_obligation_id` na obrigação.
- **Imutabilidade:** trigger no snapshot + filhos (linhas / payment allocations) após `frozen_at`.
- **Outbox durável:** `fiscal_outbox_jobs` com `UNIQUE (clinic_id, idempotency_key)`, `fencing_token`, lease; índice pending/leased.
- **Protocolo pré-HTTP:** reservar `serie/document_number` + documento `prepared` + outbox **na mesma TX** antes de qualquer chamada governamental; recovery via lease expirado + `recover_unknown`.
- **RLS:** fail-closed.

### 198 — Cofre (ADR-F03) — schema apenas

- Metadados em `security_certificate_vault`; ciphertext em `security_certificate_secret_blobs`.
- Unicidade de segredo ativo por `(tenant, owner, purpose, environment, secret_type)`.
- Upload real **bloqueado em código** até GO ADR-F03. Ladybug Labs: PFX só via path/env fora do Git (padrão PoC), sem vault.

---

## 3. Compatibilidade G-03 (confirmada no modelo)

| Artefato G-03 | Consumo fiscal |
|---|---|
| `hub_receivables.header_discount_applied` | Espelho `fiscal_allocation_snapshots.header_discount_applied_cents` (centavos); **proibido** recalcular float da comanda |
| Recebível complementar / `hub_create_complementary_receivable_atomic` | `parent_receivable_id` + `complementary_of_obligation_id`; cobertura por `receivable_line` |
| Crédito tutor / `payment_id` | Alocação em `fiscal_payment_allocations` com `t_pag_rule_status` (crédito ainda `pending_accountant_approval`) |
| `hub_financial_idempotency_requests` | Independente; outbox fiscal tem `idempotency_key` própria — sem colisão de tabela |
| RPCs atômicas / locks | Fatia 5 (bloqueada) usará ordem `receivable → fiscal_obligation`; Fatia 3 não altera RPCs financeiras |
| Migration **194** | Reservada; fiscais **195+** não renumeram nem editam 194 |

Contratos TS (`@petimi/fiscal-contracts` allocation) já validam `headerDiscountAppliedCents` e flag complementar.

---

## 4. ADR-F02 — pontos de decisão (aprovação)

Ver texto integral em [`ADR_HUB_FISCAL_FUNDACAO.md`](ADR_HUB_FISCAL_FUNDACAO.md) §ADR-F02.

Checklist de GO:

1. [ ] FKs compostas + EXCLUDE unidade-emitente + EXCLUDE configs/perfis aprovados  
2. [ ] Coberturas anti-duplicidade + identidade documento + unknown sem nova numeração  
3. [ ] Snapshots imutáveis + alinhamento G-03 em centavos  
4. [ ] Outbox com fencing/idempotência e protocolo identidade-antes-HTTP  
5. [ ] RLS fail-closed aceito (autorização no backend/`service_role`)  
6. [ ] Numeração 195–198 sem conflito com 194  
7. [ ] Gate 0 fechado / Fatia 5 bloqueada / produção não autorizada por schema  

**Pedido:** aprovar ADR-F02 + aplicar `195–197` (e `198` só como schema vazio/metadados) **somente** em development/staging após GO explícito.

---

## 5. ADR-F03 — custódia de certificados reais (aprovação separada)

Ver §ADR-F03 no mesmo ADR. Resumo do que se pede aprovar:

- Envelope AES-256-GCM + AAD canônico + KEK fora do Postgres (KMS).  
- Isolation `purpose` / `environment` / `owner_kind`.  
- Sem download de chave; wipe em exclusão lógica; crypto-shredding em backups.  
- Até o GO: **somente** sintéticos no vault de teste; homologação Ladybug Labs via **PFX efêmero em memória** a partir de path fora do repositório (igual PoC), **sem** INSERT em `security_certificate_secret_blobs`.

**Pedido:** aprovar ADR-F03 antes de qualquer endpoint de upload/persistência de A1 real (mesmo de homologação).

---

## 6. Validação outbox / identidade (já coberta em testes de engine)

Pacote `@petimi/fiscal-engine` — `InMemoryDurableOutboxStore`:

- Reserva identidade + enqueue antes de HTTP.  
- Bloqueio de identidade duplicada e de `environment=production`.  
- Recovery após “reinício”: lease expirado + fencing; worker stale rejeitado.  
- Idempotência de enqueue.

Adapter SQL (`FOR UPDATE SKIP LOCKED` em `fiscal_outbox_jobs`) fica pendente da aplicação das migrations.

---

## 7. Marco UI NFS-e live — evidências sanitizadas (`PASS` 05/12/2026)

Checklist (Produção Restrita / `tpAmb=2`, A1 efêmero local, **0** blobs no vault):

1. [x] **Autorização** via UI Hub (`POST .../homologation/nfse/issue`).  
2. [x] **Persistência** identidade-antes-HTTP (obrigação/documento/outbox); reabertura da UI mostra o doc.  
3. [x] **Reinício real** da API; doc recuperável no Preprod sem nova identidade.  
4. [x] **UNKNOWN** recuperado pela UI (`recover`, `newIdentityCreated: false`).  
5. [x] **Downloads** XML autorizado + DANFSe PDF pela UI.  
6. [x] **Cancelamento** `e101101` pela UI → documento cancelado.  
7. [x] Gate 0 FECHADO · Fatia 5 BLOQUEADA · `tpAmb=1` bloqueado · sem vault A1.

Detalhes sanitizados: [`HUB_FISCAL_POC_ETAPA0_REPORT.md`](HUB_FISCAL_POC_ETAPA0_REPORT.md) §5.1.2.

## 8. Próximos passos (pós-marco UI)

1. Substituição `e105102` + asserts DANFSe + hardening `unknown_outcome` / concorrência.  
2. Telas Eventos / Pendências / Exportação / onboarding; NFC-e `--sim` na UI.  
3. ADR-F03 matriz KMS (sem contratar) + cofre **somente sintético**.  
4. Contratos comerciais add-on (sem cobrança).  
5. Fatia 5 / Caixa / Estoque / produção / Parceiros Fundadores: **continuam bloqueados**.
