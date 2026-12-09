# Handoff — Reauditoria independente do Hub Fiscal (Grok)

**Status deste pacote:** versão **disponibilizada** para homologação independente.  
**Não** considerar o módulo Fiscal homologado. **Não** emitir GO/NO-GO neste documento — isso é da reauditoria.

| Campo | Valor |
|-------|--------|
| Branch | `staging` |
| Último commit de código fiscal | `925cbbbc` (PostgREST/paridade; docs posteriores não mudam runtime) |
| SHA publicado | `149e9ae7b15b148322b5d19023b225144c8bd47b` — **fonte autoritativa:** `GET /health/version` no momento da reauditoria |
| Hub | `https://hub-staging.petmi.app` |
| API | `https://backend-staging-334260f3.up.railway.app` |
| Supabase | Preprod `afstcbhcbrkvbihtjbww` (PG 17.x) — migration `fiscal_reaudit_integrity_206` |
| Baseline NO-GO | `704da808` |
| Produção | **Intocada** (`jmfvoabsjxjjrxuzhxzh` sem funções fiscais) |
| Status do pacote | Disponibilizado para reauditoria independente — **não homologado** |

## Documentos de apoio

- [Investigação de dados](./HUB_FISCAL_REAUDITORIA_INVESTIGACAO_DADOS.md) — inconsistências preservadas (sem correção automática).
- [Matriz de rastreabilidade](./HUB_FISCAL_REAUDITORIA_MATRIZ_RASTREABILIDADE.md) — achado → correção → teste → residual.
- Relatório original NO-GO: máquina local `~/Downloads/homologacao-fiscal.md` (não versionado).

## Travas (obrigatório preservar)

- Gate 0 fechado · Fatia 5 bloqueada · NFC-e live bloqueada · `tpAmb=1` desabilitado · vault real bloqueado · G-03 isolado.
- Sem deploy em produção · Sem desligar Vercel Deployment Protection · Sem `railway up` · Sem alterar dados históricos automaticamente.

## Cutover — alinhamento Vercel / Railway / Supabase

Ordem executada: (1) dry-run 206 → (2) `apply_migration` 206 → (3) push `staging` → (4) deploy Railway por SHA → (5) smoke health.

| Camada | Esperado | Observado |
|--------|----------|-----------|
| Git `origin/staging` | HEAD remediação + docs | `149e9ae7` (push desde `704da808`) |
| Railway API `/health/version` | `commitHash` = SHA · env staging | `149e9ae7b15b148322b5d19023b225144c8bd47b`, `deployment_env=staging`, Node `v22.23.5` |
| Railway deploy | SUCCESS | `cc7394d8-f0c8-4f9f-978e-db2ebe11acde` |
| Vercel Hub `petmi-hub` | READY no mesmo SHA | `dpl_Av4NpGSaotBowf6eVhSqp1wYGJae` READY; alias `hub-staging.petmi.app` |
| Supabase preprod | `fiscal_reaudit_integrity_206` | version `20261209170829`; `fiscal_issue_requests` existe |
| Grants §16 | 0 fn/rel fiscal para anon/authenticated | Confirmado pós-apply (`fn_exposed=[]`, `rel_exposed=[]`, RLS on) |
| Dados históricos | Intactos | Mesmos 5 docs/status; `05938` e órfã `ec5edbf9` preservados; overview `rejected_unreconciled` nos 2 prepared+outbox failed |
| Compat cutover | Schema 206 antes da API nova | Pré-deploy `/health/version` 404 (API antiga); pós-deploy OK. RPCs antigas `outbox_lease` removidas — API antiga incompatível com outbox; janela fechada pelo deploy imediato |
| Travas no `/health/version` | locks fiscais | `production_emission_compiled_lock=true`, `nfe55_commercial_compiled_lock=true`, `tp_amb_allowed=2`, `module_gate=allowlist_only` |

Smoke **mínimo de disponibilidade** (implementação — **não** é homologação funcional):

- `GET /health/live` → `{"status":"ok"}`
- `GET /health/version` → SHA + `deployment_env=staging` + locks
- `GET /api/hub/fiscal/status` sem token → `401` (rota viva, auth exigida)

## Evidências técnicas já executadas (implementação)

| Suíte | Resultado |
|-------|-----------|
| `packages/fiscal-engine` node:test | 39/39 |
| Backend `npm run test:node` (PG 17.6 + PostgREST 13.0.7 + sefaz-sim) | 149/149 |
| Jest fiscal | 68/68 |
| hub-ui vitest `src/pages/fiscal` | 5/5 |
| `tsc` backend | limpo |
| hub-web `tsc` | 127 erros (baseline 140); **0** fiscal |
| Jest backend completo (legado) | 1181 pass / 61 fail **não fiscais** |

Destaque da suíte HTTP local: RPCs/tabelas negadas a anon/authenticated; emissão+replay+conflito; corpo falsificado; resposta perdida+retomada; concorrência; cancelamento `e101101`; troca de regime; isolamento; aprovação de config.

## Fluxos disponíveis para homologação

1. Onboarding emitente + vínculo unidade (incl. encerrar vínculo) + configuração tributária aprovável.
2. Perfis: rascunho, vigência futura, aprovação com validação de código, histórico de versões.
3. Catálogo: vínculos atômicos, herança de grupo, mesmo emitente obrigatório.
4. Emissão NFS-e homologação via **orquestrador** (pedido idempotente, identidade durável, outbox por job/clínica).
5. Cancelamento com motivo codificado → evento `e101101` + artefato.
6. Substituição **sem** fallback fictício (bloqueio se dado incompleto).
7. Listagem/overview: valores (`total_net_cents`), `display_status` (ex. rejeição não reconciliada).
8. Export ZIP com filtros de servidor.
9. RBAC: CADMIN issue/config/cancel; CMANAGER/CFINANCE read/reconcile/export; CASSISTANT sem fiscal.
10. Flags: produção / `tpAmb=1` → módulo desabilitado.

## Cenários que o Grok precisa retestar

Prioridade alinhada ao NO-GO anterior:

1. UI perfis/vínculos e cobertura **não** ficam em “Carregando…”.
2. Lista de documentos mostra **valor** (não “—”); rejeitados não como “pronto para transmissão”.
3. DANFSe de cancelado/substituído com indício de situação; checagem de conformidade.
4. Emissão / cancelamento / substituição ponta a ponta em homologação (UI + API staging).
5. Idempotência: mesma chave não reenvia; concorrência; retomada após UNKNOWN.
6. Isolamento outra clínica / outra unidade; RBAC não-CADMIN.
7. Corpo falsificado ignorado/recusado na API publicada.
8. ZIP filtrado; contadores de status coerentes com a visão geral.
9. Grants: PostgREST com anon **não** executa RPCs fiscais no preprod pós-206.
10. `/health/version` do Railway = SHA do Hub Vercel.

## Gaps conhecidos e dependências externas

| Gap | Notas |
|-----|--------|
| Dados legados | `05938`; docs prepared+outbox failed; órfã `ec5edbf9`; emitente `unknown`/IM/IE — **não** auto-corrigidos |
| NFC-e multi-item, descontos, plano misto | Lacuna de produto — fora desta fatia |
| NFC-e governamental / vault / produção | Bloqueados de propósito |
| Parecer contábil / Gate 0 | Fechado |
| Eventos históricos | Tabela vazia no legado; só fluxos novos preenchem |
| SEFIN homologação | Dependência de rede/certificado ephemeral; sefaz-sim cobre CI local |
| Jest backend não-fiscal | 61 falhas pré-existentes — não usar como gate do Fiscal |
| Ambiente local da auditoria anterior | Front local ≠ Railway; desta vez validar **staging publicado** |

## Acesso ao Hub staging **sem** desligar a proteção Vercel

**Proibido:** desativar Deployment Protection no projeto.

### Opção A — UI manual (humano)

1. Abrir `https://hub-staging.petmi.app`.
2. Autenticar no challenge de Deployment Protection da Vercel (SSO/team) **ou** usar link de bypass compartilhado pelo time (se existir no dashboard).
3. Em seguida, login da clínica (CADMIN allowlisted, ex. fluxo Diana / Ladybug em preprod).

### Opção B — Automação / agente (Playwright)

Usar o helper existente — **não** reinventar:

- Arquivo: `apps/hub-web/e2e/helpers/etapaA/vercelProtection.ts` → `attachVercelProtectionBypass(context)`.
- Env (gitignored; **nunca** commitar nem imprimir):
  - `VERCEL_AUTOMATION_BYPASS_SECRET` ou `E2E_VERCEL_PROTECTION_BYPASS`
  - e/ou `VERCEL_OIDC_TOKEN` / `E2E_VERCEL_OIDC_TOKEN`
- O helper injeta header/cookie **somente** em requests ao Hub (`hub-staging.petmi.app` / `*.vercel.app`).
- **Não** injetar bypass na API Railway (quebra CORS no preflight).
- Credenciais de app: `backend/.env.smoke.preprod.local` / `apps/hub-web/.env.staging.local`.

### Opção C — API Railway direta

A API staging **não** usa Deployment Protection da Vercel. Health e chamadas autenticadas com Bearer do Supabase Auth (usuário allowlisted) bastam para checagens de API. Ainda assim, a reauditoria de UI exige a Opção A ou B.

## O que esta fatia **não** fez

- Não rodou Playwright E2E completo nem filtrado de regressão funcional.
- Não revalidou GO/NO-GO de produto.
- Não corrigiu dados históricos inconsistentes.
- Não promoveu para `main` / produção.

## Handoff curto (≤15 linhas)

```
Objetivo: disponibilizar staging+preprod para reauditoria Grok (não homologar).
SHA: 149e9ae7b15b148322b5d19023b225144c8bd47b (reconfirmar /health/version)
Alinhado: Git staging = Railway = Vercel petmi-hub READY = Supabase 206 (código fiscal desde 925cbbbc).
206 preprod: dry-run OK + apply; grants §16; dados históricos intactos.
Testes impl.: engine 39, node:test 149, Jest fiscal 68, vitest UI 5, tsc backend ok.
Pendência Grok: E2E/UI, bugs P0/P1 da matriz, segurança, GO/NO-GO.
Não fazer: production, railway up, desligar Vercel protection, backfill legado, abrir Fatia 5/NFC-e live/tpAmb=1/vault.
```
