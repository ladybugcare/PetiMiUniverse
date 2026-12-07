# Roadmap de permissões — produto e módulo

Este documento define a **evolução do RBAC** de roles amplas (`CADMIN`, `CMANAGER`, …) para **permissões granulares namespaced**, alinhadas às fronteiras em [PRODUCT_BOUNDARIES.md](./PRODUCT_BOUNDARIES.md).

## Estado atual (referência)

- Arquivo: `backend/src/utils/permissions.ts`.
- Padrão: `Role -> string[]` de permissões funcionais (`demand.create`, `unit.edit`, …).
- Roles de clínica: `CADMIN`, `CMANAGER`, `CASSISTANT`, `CVET_INTERNAL`.
- Existem também roles globais de app (`ADMIN`, `VET`, `FREELANCER`) em auth/rotas, fora deste mapa estático.

**Limitação**: mistura permissões de **vet-match** e **marketplace** com futuras permissões de **hub** sem namespace; difícil evoluir para entitlements por módulo.

---

## Convenção de nomes

Formato:

```text
<produto>.<recurso>.<ação>
```

Onde `<produto>` ∈ `platform`, `hub`, `clinic`, `grooming`, `boarding`, `vet_match`, `marketplace`, `admin`, `petmi_id`.

`<ação>` ∈ `read`, `create`, `update`, `delete`, `approve`, `sign`, `export`, `manage` (wildcard interno por role).

Exemplos:

- `hub.appointments.read`
- `hub.encounters.checkout`
- `vet_match.demands.publish`

---

## Catálogo sugerido — Hub (core operacional)

| Permissão | Descrição |
|-----------|-----------|
| `hub.units.read` | Ver unidades permitidas |
| `hub.units.manage` | CRUD unidades (pode ficar só CADMIN) |
| `hub.staff.invite` | Convidar staff |
| `hub.staff.manage` | Editar/remover membros |
| `hub.guardians.read` | Listar tutores |
| `hub.guardians.write` | Criar/editar tutores |
| `hub.pets.read` | Ver pets |
| `hub.pets.write` | Criar/editar pets |
| `hub.appointments.read` | Ver agenda |
| `hub.appointments.write` | Criar/editar/cancelar compromissos |
| `hub.prospects.read` | Ver arquivo de contatos (orçamentos) |
| `hub.prospects.write` | Criar/editar contatos |
| `hub.quotes.read` | Ver orçamentos |
| `hub.quotes.write` | Criar/editar/enviar/converter orçamentos |
| `hub.encounters.read` | Ver atendimentos em andamento/histórico |
| `hub.encounters.checkin` | Check-in |
| `hub.encounters.perform` | Registrar execução (notas, status) |
| `hub.encounters.checkout` | Check-out e conclusão |
| `hub.timeline.read` | Ver linha do tempo do pet |
| `hub.financial.read` | Ver recebíveis, lista «sem cobrança», dashboard financeiro, fluxo de caixa (leitura) |
| `hub.financial.write` | Despesas, ajustes em recebível, **waive** de faturação (motivo obrigatório) |
| `hub.receivables.create` | Ação «Gerar cobrança» (criar `hub_receivables` + linhas); no MVP pode coincidir com `hub.financial.write` nas mesmas roles |
| `hub.cash.session` | Abrir/fechar caixa, sangria/suprimento |
| `hub.cash.receive` | Registar pagamento na recepção (`hub_payments`) |
| `hub.payments.read` | *(Legado doc)* Preferir `hub.financial.read` |
| `hub.payments.write` | *(Legado doc)* Preferir `hub.cash.receive` + `hub.receivables.create` |
| `hub.dashboard.read` | Dashboard operacional da unidade |
| `hub.reports.read` | **Acesso à área Relatórios** (menu/página). **Não** autoriza domínio de um card, PDF nem agendamento por e-mail. |
| `hub.commissions.read_own` | Relatório **Minhas comissões** (self: staff resolvido no servidor; CADMIN sem vínculo staff → 403). |

### Relatórios Hub — responsabilidades

Fonte declarativa: `@petimi/hub-reports-contract` (espelho em `backend/src/modules/hub/reportsContract.ts`).

| Camada | Responsabilidade |
|--------|------------------|
| `hub.reports.read` | Abrir área Relatórios; **não** libera cards/PDF/schedule |
| Permissão de domínio do `report_id` (`permissionsAny`) | Acesso a dados, PDF e agendamento daquele relatório |
| `unit.view.all` + `unitMode` do contrato | Membership / consolidação; omissão de `unit_id` não amplia escopo. Na matriz atual, **só CADMIN** tem `unit.view.all` (consolidação multi-unidade). |
| `scope: self` | Isolamento por `resolveStaffIdForUser` (sem fallback global) |
| Audiência clínica | Allowlist de cards; estoque clínico forçado no backend |
| PDF | Exige `report_id` + auth completa; residual cliente em `CLIENT_CONTROLLED_PDF_REPORT_IDS` |
| E-mail agendado | Auth por `report_id` na create/edit; revalidação do proprietário no run/cron; destinatário = usuário ativo da clínica |

Helpers: `authorizeHubReport`, `resolveReportUnitScope`, `authorizeReportScheduleExecution`.

---

## Catálogo sugerido — Clinic (módulo Hub)

| Permissão | Descrição |
|-----------|-----------|
| `clinic.record.read` | Ler prontuário |
| `clinic.record.write` | Escrever evolução, anexos não sensíveis |
| `clinic.record.sign` | Assinatura profissional (vet) |
| `clinic.prescriptions.manage` | Prescrições |
| `clinic.vaccines.manage` | Cartão de vacina |
| `clinic.exams.manage` | Pedidos/resultados de exames |

**Já em uso no Hub (prefixo `hub.`):**

| Permissão | Descrição |
|-----------|-----------|
| `hub.clinic.med_orders.manage` | Criar/alterar/suspender **prescrição ativa de internação** (≠ receita). CADMIN / CMANAGER / CVET_INTERNAL; também vet com `hub.clinic.write` via cargo. |
| `hub.clinic.med_admin.write` | Registrar administração / não-administração de doses do plano. Área `clinica` + roles com clínica. |

Dados clínicos devem exigir **consentimento** registrado (ver `petmi_id` + políticas futuras).

---

## Catálogo sugerido — Grooming / Boarding (módulos Hub)

| Permissão | Descrição |
|-----------|-----------|
| `grooming.queue.read` | Ver fila operacional Banho & Tosa (`/hub/banho-tosa`) |
| `grooming.queue.manage` | Avançar estágio, prioridade, eventos de sessão (API); na **UI Hub**, edição completa do drawer também exige `hub.appointments.write` (ver plano Banho & Tosa). |
| `hub.service_types.write` | (Reutilizado) Na UI da fila B&T, utilizadores **com** esta permissão vêem preços e subtotal de referência no drawer; sem ela, vêem apenas nomes de serviços/adicionais. |
| `grooming.media.upload` | Fotos durante atendimento |
| `boarding.reservations.manage` | Reservas hotel/daycare |
| `boarding.daily_report.write` | Relatório diário |

---

## Catálogo sugerido — Vet/Match (staffing)

Mapear permissões atuais para namespace:

| Atual (exemplo) | Novo |
|-----------------|------|
| `demand.create` | `vet_match.demands.create` |
| `demand.edit` | `vet_match.demands.update` |
| `demand.view` | `vet_match.demands.read` |
| `application.approve` | `vet_match.applications.approve` |
| `application.reject` | `vet_match.applications.reject` |
| `application.create.internal` | `vet_match.applications.create_internal` |

Work proof e convites:

| Permissão | Descrição |
|-----------|-----------|
| `vet_match.work_proof.submit` | Enviar prova de plantão |
| `vet_match.work_proof.review` | Revisar/aprovar prova |
| `vet_match.invites.manage` | Convites proativos |

---

## Catálogo sugerido — Marketplace

| Atual | Novo |
|-------|------|
| `marketplace.create` | `marketplace.listings.create` |
| `marketplace.edit` | `marketplace.listings.update` |
| `marketplace.delete` | `marketplace.listings.delete` |
| `marketplace.view` | `marketplace.listings.read` |

Mensagens:

| Permissão | Descrição |
|-----------|-----------|
| `marketplace.messages.read` | Ler thread do listing |
| `marketplace.messages.write` | Enviar mensagem |

---

## Catálogo sugerido — Admin plataforma

| Permissão | Descrição |
|-----------|-----------|
| `admin.organizations.approve` | Aprovar org/clínica |
| `admin.users.impersonate` | Impersonação (se existir) |
| `admin.support.manage` | Tickets globais |
| `admin.reports.system` | Relatórios globais |

---

## Catálogo sugerido — PetMi ID

| Permissão | Descrição |
|-----------|-----------|
| `petmi_id.pet.profile.read` | Ver perfil canônico do pet |
| `petmi_id.pet.profile.write` | Atualizar dados com consentimento |
| `petmi_id.sharing.manage` | Gerir compartilhamento entre orgs |

---

## Matriz de migração — roles de clínica → permissões Hub + legado

Proposta **inicial** (ajustável por produto):

| Role | Hub core | Clinic | Grooming/Boarding | Vet-match | Marketplace |
|------|----------|--------|-------------------|-----------|-------------|
| `CADMIN` | conjunto amplo read/write + payments | configurável | configurável | manter atual | manter atual |
| `CMANAGER` | read/write unidade, sem delete org | subset | subset | manter atual | create/edit listing |
| `CASSISTANT` | appointments/encounters leitura + check-in limitado | opcional read | opcional queue | demand view | read |
| `CVET_INTERNAL` | encounters perform + pets read | record read/write conforme política | opcional | view + internal application | opcional |

> **Nota**: `CVET_INTERNAL` foi adicionado a `AppRole` em `packages/web-core/src/types.ts` (anteriormente existia apenas em `ClinicStaffRole`). O role é reconhecido em `getUserRole` e `getDashboardPathForRole`. Grooming/Boarding staff usam `CASSISTANT` com permissões namespaced (`grooming.*`, `boarding.*`) até existirem módulos dedicados.

Implementação: tabela `role_permission_defaults` ou constante versionada em código até surgir UI custom por clínica.

---

## Entitlements (módulos contratados)

Independente de role, a organização pode não ter módulo ativo:

- `module.hub_core`
- `module.clinic`
- `module.grooming`
- `module.boarding`
- `module.vet_match`
- `module.marketplace`
- `module.crm`
- `module.bi`

**Regra**: `hasPermission(user, perm)` **e** `organizationHasModule(org, module)`.

Visão comercial consolidada (planos, módulos Hub, Extensões, separação entitlement × RBAC e divergências com seeds atuais): [`COMMERCIAL_MODEL.md`](./COMMERCIAL_MODEL.md).

---

## Plano de implementação técnica (incremental)

1. **Introduzir namespaces** nas strings de permissão mantendo aliases temporários (`demand.create` → delega para `vet_match.demands.create`).
2. **Atualizar** `PERMISSIONS` em `permissions.ts` para listas com novos nomes; manter função `hasPermission` compatível.
3. **Middleware** `requirePermission('hub.appointments.read')` nos novos endpoints Hub.
4. **Frontend**: espelho em `usePermissions` / helpers; chaves alinhadas ao backend.
5. **Persistir overrides** (fase 2): `clinic_role_permissions` no banco para CMANAGER custom.

---

## Critérios de pronto (definição para “migração fase 1”)

- [ ] Todas as permissões novas de Hub listadas neste doc existem no backend.
- [ ] Nenhuma rota nova de Hub depende apenas de “estar logado na clínica”.
- [ ] Vet-match e marketplace continuam funcionando com mapa de aliases.
- [ ] Documentação de API (Swagger) referencia namespaces onde possível.
