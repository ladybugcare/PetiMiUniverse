# PetMi Hub — Incidente P0 `audit_logs`

Documento restrito de operação e revisão. Sem dados pessoais, tokens ou credenciais.

Data da contenção: 23/12/2026. Frente independente de convênios e de Recebe.

## 1. Estado da contenção em staging

Ambiente confirmado antes de qualquer alteração:

- Projeto Supabase de staging: `afstcbhcbrkvbihtjbww`
- API staging no SHA `765843eb`
- Produção **não** foi alterada

Contenção aplicada somente em `public.audit_logs`:

- `REVOKE ALL` de `PUBLIC`, `anon` e `authenticated`
- `GRANT SELECT, INSERT` apenas para `service_role`
- RLS habilitada
- Sem `DELETE`, `TRUNCATE` ou alteração de registros históricos
- 547 registros preservados

Janela da contenção: `2026-12-23T22:28:11Z` a `2026-12-23T22:28:13Z`.

A API publicada em staging ainda usa o SHA anterior, com `createAuditLog` no client anon. Enquanto o hotfix de código não for publicado, a escrita de auditoria em staging permanece interrompida. Não houve operações de comanda após a contenção até a verificação seguinte. Não restaurar acesso público como rollback.

## 2. Acesso anon eliminado

Verificações após a contenção, sem considerar resposta vazia como prova suficiente:

| Tentativa | Resultado |
|-----------|-----------|
| REST sem chave | 401 |
| REST com chave anon, `SELECT` | 401 / `42501` permission denied |
| REST com chave anon, `INSERT` | 401 / `42501` permission denied |
| REST autenticado clínica A, `SELECT` | 403 / `42501` |
| REST autenticado clínica A, filtro da clínica B | 403 / `42501` |
| REST autenticado clínica B, `SELECT` | 403 / `42501` |
| REST autenticado, `INSERT` | 403 / `42501` |
| REST `service_role`, `SELECT` | 200, 547 registros |
| `/statistics/system/recent-activity` sem token | 401 |
| Mesma rota com CADMIN ou CFINANCE de clínica | 403 |

Privilégios efetivos de `UPDATE`, `DELETE` e `TRUNCATE` para `anon` e `authenticated`: ausentes.

## 3. Grants e RLS após contenção

- RLS: ligada
- Policies: nenhuma
- Grants restantes em `audit_logs`: `service_role` com `SELECT` e `INSERT`
- `service_role` sem `UPDATE`, `DELETE` ou `TRUNCATE`
- `anon`, `authenticated` e `PUBLIC` sem privilégios de tabela

`service_role` possui `BYPASSRLS`. As policies não restringem esse client. A autorização e o isolamento por clínica continuam no backend.

## 4. Consumidores de `audit_logs`

Escrita:

- `createAuditLog` em `backend/src/utils/auditLog.ts`
- Chamadores: comandas, atendimento clínico, ações/MCP, staff, convites, signup, usuários de clínica, unidades, admin, assinaturas, aprovação de vet/freelancer

Leitura:

- `getRecentActivity` em `statisticsController` (`GET /statistics/system/recent-activity`), somente admin de plataforma, via `supabaseAdmin`

Outros:

- Script operacional `inventory-mcp-behavior-notes.sql` (leitura manual)
- Nenhum client de frontend consulta `audit_logs`
- Nenhum job identificado
- RPCs de convênios da migration local 239 **não** entram nesta frente

## 5. Correção implementada

- `createAuditLog` passa a usar somente `supabaseAdmin` (server-side)
- Exige `user_id` e `action`
- Falha de escrita lança `AuditLogWriteError` e registra `AUDIT_LOG_WRITE_FAILED` sem payload
- `clinic_id` / `unit_id` / identidade seguem o contexto já autorizado pelos callers (`req.user`, membership e `requirePermission`)
- Chamadas fire-and-forget de comanda e escrita clínica registram falha em log, sem perda silenciosa
- `getRecentActivity` deixa de ler `user_metadata` no controller e registra `AUDIT_LOG_READ_FAILED`

A chave `service_role` permanece apenas no backend.

## 6. Testes de segurança

PostgreSQL descartável (`127.0.0.1:55441`):

- `anon` e `authenticated` não leem, inserem, atualizam, apagam nem truncam
- `service_role` lê e insere, sem `UPDATE`/`DELETE`/`TRUNCATE`
- RLS ligada e sem policy pública

Unitário:

- escrita pelo client privilegiado
- identidade e tenant preservados no insert
- falha de escrita não passa em silêncio
- recusa auditoria sem `user_id`

Staging, com usuários QA fictícios:

- acessos REST acima
- insert privilegiado em transação com rollback: `clinic_id` e `unit_id` corretos, identidade presente, zero persistência do probe

A escrita ponta a ponta pela API staging só pode ser confirmada depois do deploy do hotfix. Login de admin de plataforma não estava no conjunto QA desta passagem; a leitura administrativa autorizada permanece o contrato da rota, e a leitura privilegiada no banco foi confirmada com `service_role`.

## 7. Produção: `audit_logs` vazia

Somente leitura. Produção não foi alterada.

Estado observado:

- RLS ligada, sem policies
- `GRANT ALL` ainda presente para `anon`, `authenticated` e `service_role`
- 0 registros
- `n_tup_ins = 0` e `stats_reset` nulo
- REST anon: 200 com lista vazia — isso **não** comprova segurança, só ausência de linhas visíveis
- Código em `main` ainda grava com client anon e engole o erro

Evidência de falha:

- Logs da API de produção no recorte disponível registram `Error creating audit log` com `42501` e `new row violates row-level security policy for table "audit_logs"`
- Há operação posterior na base: 117 comandas (mais antiga em 2026-06-04, mais recente em 2026-12-23) e 33 atendimentos

Hipótese confirmada para o mecanismo atual: `createAuditLog` usa anon; com RLS ligada e sem policy, o insert falha.

Não afirmar perda total de toda auditoria histórica: o recorte de logs é limitado; outras trilhas existem (`hub_comanda_events`, timeline clínica). Não houve backfill.

## 8. Período e alcance da exposição em staging

Confirmado:

- Antes da contenção, a chave anon lia `audit_logs` com RLS desligada e `GRANT ALL`
- 547 registros, 5 clínicas
- Intervalo dos registros: 2026-11-17 a 2026-12-23T20:31:01Z
- Categorias em `new_values`: identificadores operacionais e campos como `email`, `pet_name`, `staff_id`, clínica e unidade
- 2 clínicas com nome de QA/demo/teste; 3 clínicas sem esse padrão de nome
- Parte dos campos de e-mail usa domínio de QA; parte não usa esse domínio
- Não classificar o conjunto como exclusivamente fictício

`pg_stat_user_tables` desde 2026-11-10: 547 inserts, 0 updates, 0 deletes. Isso não cobre eventual atividade anterior ao reset de estatísticas.

O período em que RLS esteve desligada **antes** do primeiro registro não pôde ser datado com precisão.

## 9. Evidências de acesso externo

- Acesso durante o teste autorizado: confirmado (leitura anon de 547 registros)
- Logs REST/PostgREST do período da exposição: indisponíveis nesta passagem (CLI Supabase sem comando de logs utilizável; retenção não verificada no painel)
- Ausência de logs **não** prova ausência de acesso por terceiros
- Não há evidência nesta passagem de alteração ou exclusão dos 547 registros após 2026-11-10

## 10. Outras tabelas potencialmente afetadas

Verificação só de metadados. Sem leitura de conteúdo. Sem alteração automática.

Staging:

- 164 tabelas `public` com RLS desligada e `SELECT` para `anon` e/ou `authenticated`
- Inclui tabelas de identidade, cadastro, clínico, financeiro e operação, entre elas `users`, `clinic_users`, `clinics`, `hub_pets`, `hub_guardians`, `hub_encounters`, `hub_prescriptions`, `hub_receivables`, `hub_cash_sessions`
- Default privileges do schema `public` ainda concedem privilégios amplos a `anon`/`authenticated` em tabelas novas

Produção:

- 0 tabelas `public` com RLS desligada
- 190 tabelas com RLS ligada, zero policies e `SELECT` para anon — hoje a RLS tende a devolver vazio, mas o grant excessivo permanece. `audit_logs` de produção está nesse grupo

Proposta, **sem executar agora**: frente própria de contenção, tabela a tabela, começando por identidade, pets/tutores, clínico e financeiro. Não misturar com este hotfix.

## 11. Versionamento

- Não usar `239` (reservada localmente para H15 na frente de convênios)
- Staging está em `238`; o arquivo desta frente é `240_hub_audit_logs_rls_hardening.sql`
- Produção está em `223`; aplicar o SQL de `240` de forma independente, **sem** promover `224`–`239`
- Não alterar migrations históricas
- Staging já está contido; `240` versiona o mesmo estado de forma idempotente

## 12. Publicação independente

Não fazer push nem deploy antes da revisão. Não alterar produção nesta etapa. Não mergear staging em `main`.

Staging, depois da revisão:

1. Manter a contenção atual
2. Publicar o código do hotfix na API staging
3. Confirmar escrita legítima e REST ainda negado para anon/authenticated
4. Aplicar `240` se o estado versionado ainda não estiver registrado
5. Não publicar `239` nem migrations de convênios nesta frente

Produção, depois da revisão e **depois** do código:

1. Cherry-pick do hotfix para `main`, sem trazer staging inteiro
2. Publicar primeiro o código (`createAuditLog` com client privilegiado)
3. Só então aplicar o SQL de grants/RLS
4. Motivo da ordem: o código atual falha com RLS; o código novo consegue gravar com `service_role` mesmo antes do revoke. Revogar antes do código manteria a auditoria muda. A ordem inversa em staging já ocorreu porque a contenção emergencial veio primeiro; lá o deploy do código é o passo que restabelece a escrita

Rollback seguro: manter RLS e revokes; se a escrita falhar, restabelecer só `GRANT SELECT, INSERT` para `service_role`. Nunca desligar RLS, nunca restaurar `GRANT ALL` para anon/authenticated, nunca reexpor REST.

## 13. Riscos residuais

- Escrita de auditoria em staging interrompida até o deploy do código
- Produção continua com grants excessivos e auditoria falhando até publicação autorizada
- `getRecentActivity` ainda depende do papel admin no token, padrão já usado nas rotas de plataforma
- Alguns callers passam `clinic_id` no body depois de `requirePermission`; a mudança de client não remove essa checagem
- Payloads históricos de auditoria ainda podem conter categorias pessoais; o hotfix fecha o acesso, sem reescrever o histórico
- Default privileges amplos no schema `public`
- 164 tabelas de staging com RLS desligada
- Logs de acesso REST da exposição indisponíveis nesta passagem

## 14. GO / NO-GO

- Contenção de staging: aplicada e verificada
- Hotfix local: pronto para revisão
- Publicação de código: **NO-GO** até revisão
- Alteração de produção: **NO-GO** nesta etapa
- Convênios: preservar; não iniciar fase nova
