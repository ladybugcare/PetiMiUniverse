# Hub Fiscal — Matriz de rastreabilidade (reauditoria)

Baseline NO-GO: SHA `704da808` · Relatório: homologação independente (08/12/2026).  
Correções: commits `e37793bf`…`925cbbbc` na branch `staging`.  
Status **Corrigido (código/schema)** ≠ homologado. Homologação funcional = Grok.

| ID | Achado | Causa raiz | Correção | Teste | Evidência | Residual |
|----|--------|------------|----------|-------|-----------|----------|
| P0-01 | Outbox lease global (FIFO cross-tenant) | `hub_fiscal_outbox_lease` sem filtro de clínica/job | 206: `hub_fiscal_outbox_lease_job(clinic, job, …)`; `6de30acf` | PG + HTTP PostgREST | node:test 149/149 | — |
| P0-02 | `nDPS` / número pelo relógio | Identidade sem sequência durável | 206: `fiscal_numbering_sequences` + `hub_fiscal_next_document_number`; reserva atômica | PG concorrência | node:test | — |
| P0-03 | Autorização parcial / obrigações órfãs no lote UI | Drawer emitia doc a doc | Orquestrador backend + `fiscal_issue_requests` (`91519565`, 206) | PG orquestrador + HTTP | `fiscalIssueOrchestrator.pg.test.ts`, HTTP suite | Órfã legada `ec5edbf9` intacta |
| P0-04 | Confiança no body (unit/emitter/trib) | Controller usava campos do cliente | Resolução server-side; ignore/recusa body alheio (`91519565`, `b6f28878`) | HTTP “corpo falsificado” | HTTP PostgREST PASS | — |
| P0-05 | Isolamento clínica/unidade (lista/ZIP/artefato) | Filtro só por clínica | `8dd15df2` + escopo unidade | HTTP isolamento | PASS | — |
| P0-06 | Vínculo catálogo cross-emitter | Sem FK composta | 206 FK `(clinic, emitter, profile)`; lote atômico `099dbce5` | PG 206 | PASS | — |
| P0-07 | Código tributário inválido aprovável | `has_valid_tax_codes` = não-vazio | 206 validação de formato na aprovação; `d9b5262b` | PG approve gate | PASS | Legado `05938` permanece |
| P0-08 | Fallbacks fictícios na substituição | Constantes PoC CPF/nome/`080201` | `b6f28878` bloqueia dado desconhecido; sem inventar tomador | Jest + node | PASS | Docs históricos com tomador PoC |
| P0-09 | Rejeitado aparece como “preparado” | `legal_status` não reconciliado | View `display_status=rejected_unreconciled` (sem UPDATE) | PG view + UI pós-deploy | Schema | Dados brutos ainda `prepared` |
| P0-10 | Eventos/artefatos sem proteção | Sem imutabilidade / events vazios | 206 events + triggers imutabilidade artefatos/tentativas | PG | PASS | Histórico events=0 |
| P0-11 | DANFSe cancelado/substituído sem marca | Assert/PDF sem indício | `fiscalDanfseAssert` + apresentação | Jest unit | Código | Retestar download UI |
| P0-12 | RPCs/tabelas fiscais via anon | Default ACL Supabase + grants | 206 §16 REVOKE; só `service_role` | Paridade + HTTP RPC 401/403 | `925cbbbc` | Aplicar 206 no preprod |
| C-01 | CPF/CNPJ sem DV / alfanumérico | Parser frágil | `d9b5262b` + engine | engine + UI labels | 39/39 + vitest 5/5 | — |
| C-02 | Tags tomador PF/PJ | XML/tags inconsistentes | `d9b5262b` | engine | PASS | — |
| C-03 | CI Node desalinhado / runners mistos | Jest engolia node:test | `e37793bf` Node 22 + runners separados | CI workflow | — | — |
| C-04 | Sem `/health/version` | — | `commitHash` + `deployment_env` | Jest health | PASS | Conferir SHA em staging |
| C-05 | Constantes PoC no resolvedor | Hardcodes | `b6f28878` | XML vs config (PG/HTTP) | PASS | — |
| C-06 | Config emitente / regime vs XML | Sem aprovação tributária | 206 config + UI `d5881fe5` | HTTP approve + regime block | PASS | Emitente legado `unknown` |
| P1-01 | Perfis/vínculos “Carregando…” | N+1 / timeout catalog-status | `099dbce5` + UI `d5881fe5` | — | Código | Retestar UI staging |
| P1-02 | Valor “—” na lista | Lista sem `v_serv`/net | Overview `total_net_cents` `8dd15df2`/206 | — | Schema | Retestar UI |
| P1-03 | Contadores zerados | Stub | Contadores reais `8dd15df2` | — | Código | Retestar |
| P1-04 | Sem troca de vínculo unidade→emitente | API ausente | `setUnitEmitter(null)` / RPCs 206 `099dbce5`/`d5881fe5` | PG | PASS | Retestar UI |
| P1-05 | ZIP sem filtro servidor | Export ignorava filtros | Filtros no export `8dd15df2` | — | Código | Retestar |
| P1-06 | Vigência futura / histórico versões | `effective_from=now` | `099dbce5` | PG | PASS | Retestar UI |
| LAC-01 | NFC-e multi-item / descontos / misto | Fora do escopo da fatia | — | — | — | Gap produto |
| LAC-02 | NFC-e live / tpAmb=1 / vault / Fatia 5 / Gate 0 | Travas intencionais | Preservadas | Feature flag tests | PASS | Manter bloqueado |
| LAC-03 | Typecheck hub-web 140→127 | Dívida prévia | Telas fiscais limpas | `tsc` | 127, 0 fiscal | Fora do fiscal |

## Commits (ordem)

| SHA | Resumo |
|-----|--------|
| `e37793bf` | CI/runners, Node 22, `/health/version` |
| `6de30acf` | Migration 206 (integridade) |
| `d9b5262b` | CPF/CNPJ, tomador, códigos |
| `b6f28878` | Resolvedor sem PoC |
| `91519565` | Orquestrador |
| `8dd15df2` | Isolamento, filtros, contadores |
| `099dbce5` | Vínculos atômicos, vigência, plano |
| `d5881fe5` | UI orquestrador + config emitente |
| `925cbbbc` | PostgREST local, §16 grants, suíte HTTP |

## Evidência técnica agregada (pré-handoff)

- `@petimi/fiscal-engine`: 39/39
- Backend `node:test` (inclui PG + PostgREST 13.0.7): 149/149
- Jest fiscal: 68/68
- hub-ui vitest fiscal: 5/5
- `tsc` backend: limpo
- hub-web `tsc`: 127 erros (baseline 140), nenhum em telas fiscais
- Jest backend completo (baseline legado): 1181 pass / 61 fail — falhas **não fiscais**
