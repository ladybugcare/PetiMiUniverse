# PetiMiUniverse — Arquitetura multi-produto

Este diretório documenta a estratégia oficial para evoluir o monorepo **PetiMiUniverse** de um produto principal (PetMi Shift / staffing) para um **ecossistema modular** (Hub, Vet/Match, Marketplace, PetMi ID, Admin), sem microserviços prematuros.

## Documentos

| Documento | Conteúdo |
|-----------|----------|
| [PRODUCT_BOUNDARIES.md](./PRODUCT_BOUNDARIES.md) | Fronteiras entre platform, hub, vet-match, marketplace, petmi-id e admin |
| [HUB_DOMAIN_MODEL.md](./HUB_DOMAIN_MODEL.md) | Modelo inicial de domínio do PetMi Hub (organização, unidades, staff, tutores, pets, agenda, atendimentos, timeline) |
| [HUB_CARE_LOCATION_PARTNER_MVP.md](./HUB_CARE_LOCATION_PARTNER_MVP.md) | MVP: local de atendimento (unidade própria vs clínica parceira) |
| [HUB_GUARDIAN_CRM_VISION.md](./HUB_GUARDIAN_CRM_VISION.md) | Visão temática: tutores como CRM + família do pet + fases de entrega (complemento ao domain model) |
| [PERMISSIONS_ROADMAP.md](./PERMISSIONS_ROADMAP.md) | Permissões granulares por produto/módulo e migração a partir de roles atuais |
| [FRONTEND_MODULARIZATION.md](./FRONTEND_MODULARIZATION.md) | Plano incremental de reorganização do frontend por produto |
| [BACKEND_MODULARIZATION.md](./BACKEND_MODULARIZATION.md) | Plano incremental de reorganização do backend por módulos de domínio |
| [HUB_MVP_EPICS.md](./HUB_MVP_EPICS.md) | Fase 1 Hub — épicos, ordem de entrega e critérios de aceite |
| [HUB_BRANDING.md](./HUB_BRANDING.md) | Logo e paleta próprios do PetMi Hub (separados do PetMi Shift) |
| [HUB_EPIC1_MANUAL_QA.md](./HUB_EPIC1_MANUAL_QA.md) | Checklist de QA manual do Epic 1 (tutores / `hub_guardians`) |
| [HUB_SIGNUP_FIRST_ADMIN_AND_UNIT.md](./HUB_SIGNUP_FIRST_ADMIN_AND_UNIT.md) | **Backlog:** visão de cadastro no Hub — pessoa como admin, depois primeira unidade (vs. signup Vet centrado na empresa) |
| [HUB_QUOTES_AND_PROSPECTS.md](./HUB_QUOTES_AND_PROSPECTS.md) | Orçamentos e contatos (prospects) sem «falso cliente»; API `/api/hub/prospects` e `/api/hub/quotes` + UI Hub em `/hub/orcamentos` |
| [COMMERCIAL_MODEL.md](./COMMERCIAL_MODEL.md) | Modelo comercial SaaS Hub: planos, módulos, capacidade, trial, Fundadores, disponibilidade (canônico) |
| [HUB_PLATFORM_SUBSCRIPTION_PLAN.md](./HUB_PLATFORM_SUBSCRIPTION_PLAN.md) | Planos/assinatura Hub — schema, entitlements, fases técnicas |
| [HUB_FOUNDER_BILLING_RUNBOOK.md](./HUB_FOUNDER_BILLING_RUNBOOK.md) | Runbook Parceiros Fundadores + propostas/aceite |
| [HUB_PLATFORM_BILLING_PHASE1B_INVARIANTS.md](./HUB_PLATFORM_BILLING_PHASE1B_INVARIANTS.md) | Invariantes billing platform (vigência, graça, trial, continuidade) |
| [HUB_FINANCIAL_MODEL.md](./HUB_FINANCIAL_MODEL.md) | Modelo financeiro Hub: recebíveis, fluxo «Gerar cobrança», sem cobrança, orçamentos, caixa; `payment_link` = baixa manual; Petmi Recebe / Payment Intent (add-on); comissões |
| [ADR_HUB_RECEBE_INFINITEPAY.md](./ADR_HUB_RECEBE_INFINITEPAY.md) | ADR Petmi Recebe + InfinitePay |
| [HUB_RECEBE_INFINITETAP_DISCOVERY.md](./HUB_RECEBE_INFINITETAP_DISCOVERY.md) | Discovery InfiniteTap no Petmi Recebe (canal presencial; MVP assistido) |
| [HUB_RECEBE_INFINITETAP_IMPLEMENTATION_PLAN.md](./HUB_RECEBE_INFINITETAP_IMPLEMENTATION_PLAN.md) | Plano InfiniteTap: MVP assistido implementado; P1 S2S fora |
| [HUB_RECEBE_FOUNDER_RUNBOOK.md](./HUB_RECEBE_FOUNDER_RUNBOOK.md) | Runbook fundador Recebe (sem sandbox) |
| [HUB_FINANCIAL_IMPLEMENTATION_PLAN.md](./HUB_FINANCIAL_IMPLEMENTATION_PLAN.md) | Plano por fases (Fase 1–4) e checklist de entrega do módulo Financeiro e Caixa |
| [HUB_MANAGERIAL_FINANCE_SKETCH.md](./HUB_MANAGERIAL_FINANCE_SKETCH.md) | **Esboço:** gestão financeira gerencial (previsão orçamentária, DRE, conciliação bancária) fora do Caixa/Financeiro operacional |
| [HUB_NOTES_AND_HANDOFF_BACKLOG.md](./HUB_NOTES_AND_HANDOFF_BACKLOG.md) | **Backlog pós-MVP:** notas internas, herança orçamento/agenda → comanda, congelamento de histórico |
| [HUB_GROOMING_OPERATIONAL_PLAN.md](./HUB_GROOMING_OPERATIONAL_PLAN.md) | Plano em fases da tela operacional Banho & Tosa (Fases 0–3 concluídas) |
| [HUB_BOARDING_OPERATIONAL_PLAN.md](./HUB_BOARDING_OPERATIONAL_PLAN.md) | **MVP:** plano em fases da tela operacional Hotel & Creche |
| [HUB_PICKUP_DELIVERY_OPERATIONAL_PLAN.md](./HUB_PICKUP_DELIVERY_OPERATIONAL_PLAN.md) | **MVP:** plano em fases da tela operacional Leva e Traz |
| [HUB_COMMUNICATION_WHATSAPP_PLAN.md](./HUB_COMMUNICATION_WHATSAPP_PLAN.md) | **MVP:** comunicação com o tutor via WhatsApp click-to-chat (`wa.me`, sem custo) + in-app |
| [HUB_MVP_MANUAL_QA.md](./HUB_MVP_MANUAL_QA.md) | Cenários de QA manual passo a passo do MVP (multi-tenant, permissões, fluxos core, financeiro) |
| [HUB_STAGING_AND_BACKUP_RUNBOOK.md](./HUB_STAGING_AND_BACKUP_RUNBOOK.md) | Staging isolado, backups, restore drill e smoke multi-tenant (Fase 0) |
| [HUB_FASE0_GATE_CHECKLIST.md](./HUB_FASE0_GATE_CHECKLIST.md) | Checklist de aceite da Fase 0 (segurança e estabilidade) |
| [HUB_SPECIAL_PRICES.md](./HUB_SPECIAL_PRICES.md) | Preços especiais (pet/tutor/plano) e aprovação financeira |
| [HUB_CLINICAL_BILLABLE_SERVICES.md](./HUB_CLINICAL_BILLABLE_SERVICES.md) | Serviços cobráveis em cirurgia/internação + preço variável na comanda do atendimento |
| [PETMI_CONNECT_PHASE2.md](./PETMI_CONNECT_PHASE2.md) | PetMi Connect Fase 2: MCP clínico, confirmação no ChatGPT e Hub como fonte única |
| [HUB_CONVENIOS.md](./HUB_CONVENIOS.md) | Índice da gestão manual de convênios veterinários (Fase 0 aprovada; Fase 1A local; 1A.4 interrompida por mismatch de SHA em staging) |
| [HUB_AUDIT_LOGS_P0_INCIDENT.md](./HUB_AUDIT_LOGS_P0_INCIDENT.md) | Incidente P0 de `audit_logs`: contenção, hardening e publicação independente (documento restrito, sem dados pessoais) |

## Princípios

1. **Modular monolith**: um API e um Postgres (Supabase) no curto/médio prazo; fronteiras fortes em código, schema e eventos.
2. **Platform core primeiro**: identidade, RBAC, organizações/unidades, notificações, billing base e PetMi ID como camadas compartilhadas.
3. **Hub como SO do negócio pet**: agenda, pets/tutores, atendimento e operação multi-unidade antes de módulos profundos (clínica avançada, AI).
4. **Entitlements por organização**: módulos comerciais (Clinic, Grooming, Hotel, Staffing, CRM, BI) ativados por assinatura/feature flag.

## Relação com o código atual

- Backend: `backend/src/` (Express + TypeScript + Supabase).
- Site institucional: `apps/petmi-web/` (Vite) — domínio alvo `https://petmi.app` (ver cutover em `apps/petmi-web/README.md`).
- PetMi Hub: `apps/hub-web/` + `packages/hub-ui/`.
- PetMi Shift (staffing): `frontend/src/` (CRA + React Router) — domínio alvo `https://shift.petmi.app`.
- Migrações SQL: `backend/database_migrations/` (`petimi_vet/`, `petimi_hub/`) e `supabase/migrations/`.

Documentos operacionais existentes (multi-unidade, demandas, marketplace) permanecem em `docs/` na raiz; este subdiretório é a **fonte de verdade** para evolução multi-produto.
