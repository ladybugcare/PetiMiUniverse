# Migrations Fiscais — Aguardando Aprovação Formal (`ADR-F02`)

> **STATUS: APLICADO EM DEVELOPMENT/PREPROD (`afstcbhcbrkvbihtjbww`) — NÃO aplicar em produção.**
> **DEV-FISCAL-001 / Fatia 3**
> **Data de preparação:** 05/12/2026 · **GO ADR-F02:** 05/12/2026
> Cópias oficiais também em `../195`–`../198` + `../199` + `../200` (RPCs outbox).

## Numeração confirmada no repositório

A sequência numérica em `backend/database_migrations/petimi_hub/` já consome:

| Nº | Arquivo | Domínio |
|---|---|---|
| 190–193 | vermifugação / timeline / EAN | Clínica / Estoque |
| **194** | `194_hub_financial_integrity_g03.sql` | **Financeiro G-03 (em validação complementar)** |

Portanto, as migrations fiscais estruturais **começam em `195`** (não mais `190_+` do ADR original da Fatia 1).

Os ADRs foram atualizados para refletir `195_+`.

## Arquivos neste diretório

| Arquivo | Conteúdo |
|---|---|
| `195_create_fiscal_emitters_unit_links_and_config.sql` | Emitentes, vínculo temporal unidade→emitente (`tstzrange` + `EXCLUDE`), configs versionadas, autorização de produção separada |
| `196_create_fiscal_tax_profiles_and_catalog_links.sql` | Perfis fiscais versionados + links tipados a serviços/itens (sem FK polimórfica frouxa) |
| `197_create_fiscal_obligations_documents_outbox.sql` | Obrigações, coberturas anti-duplicidade, snapshots imutáveis, documentos, tentativas, eventos, outbox, artefatos |
| `198_create_security_certificate_vault.sql` | Cofre desacoplado (metadados + blobs cifrados); upload de certs reais continua bloqueado até ADR-F03 |

## Alinhamento obrigatório com G-03

Antes de aplicar, validar compatibilidade com:

- `hub_receivables.header_discount_applied`
- recebíveis complementares (`hub_create_complementary_receivable_atomic`)
- crédito do tutor (`hub_customer_credit_movements.payment_id`)
- RPCs atômicas e ordem canônica de locks
- idempotência financeira (`hub_idempotency_keys` / operações `complementary_receivable`)

O snapshot fiscal deve consumir `header_discount_applied` e `net_amount_at_sale` como fontes canônicas — nunca recalcular desconto de cabeçalho por float a partir da comanda após faturamento.

## Critérios de aprovação antes de aplicar

1. Revisão formal de `ADR-F02` (FKs compostas, anti-sobreposição, imutabilidade, retenção) — ver [`HUB_FISCAL_FATIA3_REVIEW_PACKAGE.md`](../../../../docs/architecture/HUB_FISCAL_FATIA3_REVIEW_PACKAGE.md).
2. Confirmação de que **194** está estável em staging (frente G-03 / worktree `feat/hub-g03-validation`).
3. Autorização explícita para aplicar `195–198` **somente** em development/staging.
4. Gate 0 permanece FECHADO; nenhuma autorização de `tpAmb=1`.
5. Upload/persistência de A1 reais somente após GO separado de `ADR-F03` (schema `198` pode existir sem blobs reais).

## Revisões SQL (05/12/2026)

- FK `(clinic_id, unit_id)` em `fiscal_unit_emitters` + `units_clinic_id_id_key`.
- `EXCLUDE` gist para configs/perfis **approved** com vigência sobreposta.
- Triggers de imutabilidade também em linhas/alocações de pagamento do snapshot.
- Comentários de protocolo outbox + identidade pré-transmissão.
- RLS fail-closed documentado em todas as tabelas.
