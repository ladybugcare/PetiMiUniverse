# PetMi Hub — SQL migrations

Migrations do **PetMi Hub** (tutores, pets, tipos de serviço por clínica). Executar no **Supabase SQL Editor** na ordem indicada.

Cada arquivo `.sql` tem **prefixo numérico** (`001_`, `009a_`, `050b_`, …) igual ao número do item abaixo — no explorador de arquivos eles já aparecem na ordem de execução. Letras (`a`, `b`, …) são sub-itens do mesmo bloco (ex.: `009a` depois de `009`).

## Ordem recomendada

1. **`001_create_hub_guardians.sql`** — `hub_guardians`  
   **Pré-requisito:** função `moddatetime` (ver `petimi_vet/create_moddatetime_function.sql`).

2. **`002_create_hub_pets_and_pet_guardians.sql`** — `hub_pets` + `hub_pet_guardians`

3. **`003_create_hub_service_types.sql`** — `hub_service_types`

4. **`004_alter_hub_service_types_catalog.sql`** — colunas `service_group`, `description`, `allow_scheduling`, `agenda_color`, `internal_notes`, `code_locked`; índice único parcial `(clinic_id, code)` só para linhas não arquivadas (`deleted_at IS NULL`).

5. **`005_alter_hub_service_types_pricing.sql`** — `cost_amount`, `sale_amount` (`numeric(12,2)`, ≥ 0), valores em **BRL (R$)** na UI; margem calculada no cliente.

6. **`006_alter_hub_service_types_pricing_matrix.sql`** — `pricing_matrix` (JSONB, nullable): preços por porte, período, tipo de consulta ou faixa de km num único serviço. Ver [`docs/architecture/HUB_SERVICE_TYPES_PRICING_MATRIX.md`](../../docs/architecture/HUB_SERVICE_TYPES_PRICING_MATRIX.md).

7. **`007_alter_hub_guardians_client_profile.sql`** — colunas extra em `hub_guardians` (PF/PJ, documentos, endereço, `client_status`). Executar depois de `001_create_hub_guardians.sql`.

8. **`008_create_hub_inventory.sql`** — `hub_suppliers`, `hub_manufacturers`, `hub_inventory_items`, `hub_inventory_lots`, `hub_stock_movements`; índices únicos parciais EAN e SKU por clínica.

9. **`009_create_hub_staff.sql`** — `hub_staff_members` (cadastro de equipe, CRMV, agenda, acesso Hub opcional) + `hub_staff_service_types` (N:N com `hub_service_types`). Executar depois de `003_create_hub_service_types.sql` e com `units` / `clinic_users` existentes.

   - **`009a_alter_user_invitations_staff_member_id.sql`** — coluna `staff_member_id` em `user_invitations` para vincular convite Hub ao registro em `hub_staff_members`. Executar após `009_create_hub_staff.sql` e com `user_invitations` (petimi_vet) existente.

   - **`009b_alter_hub_staff_specialties_array.sql`** — converte `hub_staff_members.specialties` de `text` para `text[]` (IDs do catálogo `public.specialties` + nomes livres, alinhado a `vets.specialties`). Executar em bases que já tinham a coluna como `text`.

10. **`010_alter_hub_staff_birth_date.sql`** — coluna opcional `birth_date` em `hub_staff_members`. Executar em bases criadas antes desta coluna existir em `009_create_hub_staff.sql`.

11. **`011_create_hub_staff_photos_bucket.sql`** — bucket Storage `hub-staff-photos` (upload de foto via `POST /api/hub/staff/photo`). Executar no projeto Supabase onde corre o Hub.

12. **`012_create_hub_appointments.sql`** — `hub_appointments` (agenda: horários, staff opcional, tipo de serviço, pet/tutor, `appointment_kind` para hotel/L&T) + `hub_agenda_calendar_blocks` (feriados/fechamentos na vista mês). Executar depois de `009_create_hub_staff.sql`, `002_create_hub_pets_and_pet_guardians.sql` e `003_create_hub_service_types.sql`.

    - **`012a_alter_hub_appointments_clinical_kinds.sql`** — amplia `appointment_kind` com `clinical_walk_in` (encaixe clínico imediato) e `clinical_emergency` (urgência registrada na agenda no momento da abertura). Executar depois de `012_create_hub_appointments.sql` (e antes ou depois de `025f_alter_hub_encounters_hub_service_type.sql`, conforme a ordem no projeto).

    - **`012b_alter_hub_appointments_walk_in_kind.sql`** — adiciona `walk_in` (encaixe genérico para B&T, Hotel, etc. via agenda). Executar depois de `012a_alter_hub_appointments_clinical_kinds.sql`.

13. **`013_alter_hub_appointments_multi_service_and_recurrence.sql`** — Suporte a múltiplos serviços por agendamento e recorrência: cria `hub_appointment_series` (regras de recorrência) e `hub_appointment_services` (N:M serviço↔agendamento); adiciona colunas `title`, `description`, `series_id`, `series_occurrence_date` em `hub_appointments`. Executar depois de `012_create_hub_appointments.sql`.

    **Erro «Could not find the 'description' column of 'hub_appointments'»:** a API espera estas colunas. Executar o ficheiro **13** completo *ou*, só para séries + `title`/`description`/`series_id`, o atalho idempotente **`013a_alter_hub_appointments_ensure_series_title_description.sql`** (não cria `hub_appointment_services`; para multi-serviço continua a ser necessário o **13** completo). Depois do SQL, se o PostgREST ainda acusar coluna em falta, aguardar o reload do schema ou usar `NOTIFY pgrst, 'reload schema';` conforme o projecto.

14. **`014_alter_hub_pets_size_tier.sql`** — Coluna `size_tier` em `hub_pets` (porte para precificação). Backfill `medio` para legado. Executar depois de `002_create_hub_pets_and_pet_guardians.sql`.

15. **`015_alter_hub_appointment_services_pricing_snapshots.sql`** — Snapshot de custo/venda e tier por linha em `hub_appointment_services`; override `pricing_porte_tier` em `hub_appointments`. Executar depois do item 13.

16. **`016_create_hub_clinic_settings.sql`** — `hub_clinic_settings` (`pet_puppy_max_months`, default 8). Executar com `clinics` e `moddatetime` disponíveis.

17. **`017_create_hub_service_groups.sql`** — `hub_service_groups` (nome, slug, `color`, `display_order` por clínica). A cor na agenda do Hub vem do grupo quando existir linha com o mesmo `slug` que `hub_service_types.service_group`. Executar depois de `004_alter_hub_service_types_catalog.sql`. O backend garante automaticamente os grupos canônicos (Banho & Tosa, Hotel, Creche, Clínica, Cirurgia, Leva e Traz, Internação, Outros) na primeira listagem de serviços/grupos por `clinic_id`.

18. **`018_alter_hub_pets_coat_fields.sql`** — Colunas `coat_color` e `coat_type` em `hub_pets`; `coat_type` é usado por precificação de Banho & Tosa por pelagem. Executar depois do item 2 (ou em bases já com pets).

19. **`019_alter_hub_appointment_services_coat_pricing_snapshots.sql`** — Override `pricing_coat_type` no agendamento e snapshot `pricing_coat_type_applied` por linha. Executar depois do item 15.

    **Erro «Could not find the 'pricing_coat_type' column of 'hub_appointments'»:** executar **`019a_alter_hub_appointments_pricing_overrides_catchup.sql`** (inclui itens 15+19 e `financial_notes`) *ou* os ficheiros 15 e 19 em sequência. Depois, se a API ainda acusar coluna em falta, aguardar o reload do schema ou correr `NOTIFY pgrst, 'reload schema';`.

20. **`020_alter_hub_service_groups_archived_at.sql`** — Coluna `archived_at` em `hub_service_groups` (arquivar grupo sem apagar; evita recriação automática do slug canônico). Executar depois do item 17.

21. **`021_create_hub_prospects_and_quotes.sql`** — `hub_prospects` (contato mínimo), `hub_quotes`, `hub_quote_pets`, `hub_quote_lines`. Executar depois de `001_create_hub_guardians.sql`, `003_create_hub_service_types.sql`, `units`. Ver [HUB_QUOTES_AND_PROSPECTS.md](../../docs/architecture/HUB_QUOTES_AND_PROSPECTS.md).

22. **`022_alter_hub_quotes_v2.sql`** — Orçamentos v2: desconto geral (`discount_kind`/`discount_value`), `subtotal_amount`, `client_notes`, `valid_days` configurável, `public_token`, status `awaiting_return`; campos `coat_type`/`age_months`/`sex` em `hub_quote_pets`; nova tabela `hub_quote_line_pets` (preço por linha × pet); `hub_prospects.tax_id` passa a opcional. Executar depois do item 21.

23. **`023_alter_hub_quote_lines_pricing_variant.sql`** — Coluna `pricing_variant` (jsonb) em `hub_quote_lines` para guardar período / tipo de consulta / faixa km escolhidos na UI. Executar depois do item 21 (ou 22).

24. **`024_alter_hub_appointments_financial_notes.sql`** — Coluna `financial_notes` em `hub_appointments` (já incluída no catch-up do item 19 acima se usar esse atalho).

25. **Módulo Clínica** (executar nesta ordem, depois de pets, staff e appointments):
    - **`024a_create_hub_clinical_cases.sql`** — casos clínicos (`hub_clinical_cases`); pré-requisito do intake e dos atendimentos.
    - **`025a_alter_hub_appointments_intake_case.sql`** — colunas opcionais `intake_hub_case_id`, `intake_create_new_case`, `intake_new_case_title` em `hub_appointments` (fluxo «Agendar consulta de rotina» na agenda; consumidas ao abrir o atendimento pelo slot). Requer `hub_appointments` e `hub_clinical_cases`.
    - **`025b_create_hub_encounters.sql`** — atendimentos clínicos (`hub_encounters`)
    - **`025c_alter_hub_encounters_add_case.sql`** — coluna `hub_case_id` em `hub_encounters`
    - **`025d_alter_hub_encounters_case_not_null.sql`** — `hub_case_id` NOT NULL (após backfill)
    - **`025e_alter_hub_encounters_nullable_pet_emergency.sql`** — torna `pet_id` e `hub_case_id` nullable em `hub_encounters` para suportar urgências abertas sem identificação. **Obrigatório** se o ambiente já aplicou `025d_alter_hub_encounters_case_not_null.sql`. Executar depois de `025b_create_hub_encounters.sql`.
    - **`025f_alter_hub_encounters_hub_service_type.sql`** — coluna opcional `hub_service_type_id` em `hub_encounters` (denormalização; a API usa o serviço em `hub_appointments` quando o atendimento está vinculado à agenda). Executar depois de `025b_create_hub_encounters.sql` e `003_create_hub_service_types.sql` apenas se quiser essa coluna no banco.
    - **`025g_create_hub_pet_clinical_flags.sql`** — alertas por pet (alergias, cardiopata, etc.)
    - **`025h_create_hub_encounter_events.sql`** — timeline de evolução
    - **`025i_create_hub_prescriptions_vaccinations.sql`** — prescrições e vacinas
    - **`025j_create_hub_clinical_attachments.sql`** — anexos/exames (metadados; bucket `hub-clinical-files` se aplicável)

    **Erro «Could not find the table 'public.hub_clinical_attachments'»:** executar **`025j_create_hub_clinical_attachments.sql`** no SQL Editor (requer `hub_encounters` e `hub_pets` já criados). O ficheiro termina com `NOTIFY pgrst, 'reload schema';` — se o erro persistir, aguardar ~1 min ou repetir o `NOTIFY` manualmente.
    - **`025k_create_hub_hospitalizations.sql`** — leitos e internações
    - **`025l_create_hub_surgeries.sql`** — cirurgias
    - **`025m_create_hub_clinical_templates.sql`** — tabela `hub_clinical_templates` (legado; a API/UI de templates clínicos não está exposta no produto por ora — pode ignorar se a base ainda não tiver esta tabela)
    - **`025n_backfill_hub_clinical_cases.sql`** — backfill 1:1 de casos para atendimentos legados (uma vez)
    - **`025o_create_hub_prescription_documents.sql`** — documentos de receita versionados
    - **`025p_create_hub_clinical_exams.sql`** — exames clínicos
    - **`025q_alter_hub_clinical_attachments_add_exam.sql`** — vínculo anexo ↔ exame
    - **`025r_create_hub_hospitalization_events.sql`** — eventos de internação
    - **`025s_alter_hub_hospitalizations_fase7.sql`** — internação avançada (Fase 7)
    - **`025t_alter_hub_surgeries_fase8.sql`** — cirurgias avançadas (Fase 8)
    - **`025u_alter_hub_vaccination_records_fase6.sql`** — vacinas completas (Fase 6)
    - **`025v_create_hub_clinical_timeline_events.sql`** — timeline canônica de eventos clínicos
    - **`025w_create_hub_clinical_document_versions.sql`** — audit trail por snapshot versionado

26. **`026_create_hub_service_group_job_functions.sql`** — `hub_service_group_job_functions` (liga `service_group_slug` a `job_title` da equipe para sugestão na agenda) + coluna opcional `description` em `hub_service_groups`. Executar depois do item 17. O backend preenche mapeamentos padrão (Banho & Tosa → groomer, Clínica → vet/auxiliar/enfermeiro, etc.) de forma idempotente.

27. **`027_alter_hub_service_types_is_addon.sql`** — Coluna `is_addon` em `hub_service_types` (catálogo de adicionais vs serviços principais). Executar depois do item 3.

28. **`028_create_hub_service_group_addons.sql`** — Universo de adicionais por grupo (`hub_service_group_addons`). Executar depois dos itens 17 e 27.

29. **`029_create_hub_service_type_addon_availability.sql`** — Disponibilidade por serviço principal (`hub_service_type_addon_availability`). Executar depois do item 28.

30. **`030_alter_hub_appointment_services_pricing_variant.sql`** — (se ainda não aplicado) `pricing_variant` jsonb nas linhas de agendamento, incluindo `custom_tier_index` para preço personalizado. Executar depois do item 15 (e 19 se usar precificação por pelagem).

    **Erro «Could not find the 'pricing_variant' column of 'hub_appointment_services' in the schema cache»:** executar este ficheiro no SQL Editor; o script termina com `NOTIFY pgrst, 'reload schema';`. Se o erro persistir, aguardar ~1 min ou correr `NOTIFY pgrst, 'reload schema';` manualmente. O cabeçalho do agendamento pode ser criado mesmo quando a inserção das linhas falha — após aplicar a migration, volte a editar o agendamento ou crie um novo para gravar as linhas com snapshot.

31. **Módulo Banho & Tosa — Fase 2** (obrigatório para Kanban com estágios e avulso):
    - **`031_create_hub_grooming_sessions.sql`** — `hub_grooming_sessions` + `hub_grooming_events` (inclui `NOTIFY pgrst, 'reload schema'`)
    - Plano completo: [`HUB_GROOMING_OPERATIONAL_PLAN.md`](../../docs/architecture/HUB_GROOMING_OPERATIONAL_PLAN.md).

32. **Módulo Banho & Tosa — Fase 3** (drawer operacional: checklist, **adicionais** na sessão, linhas executadas, tags):
    - **`032a_alter_hub_appointment_services_executed.sql`** — `executed_at` / `executed_by_staff_id` em `hub_appointment_services`.
    - **`032b_create_hub_grooming_session_extras.sql`** — **adicionais** por sessão (tabela `hub_grooming_session_extras`; rota API `/extras`).
    - **`032c_create_hub_grooming_checklist_templates.sql`** — templates opcionais por clínica (sem linha, o backend usa checklist padrão em código).

33. **Fase 4 — UX Banho & Tosa:** **`033_alter_hub_pets_avatar_url.sql`** — coluna `avatar_url` em `hub_pets` para foto no card quando existir URL (upload dedicado de pet: ver [HUB_PET_REGISTRATION.md](../../docs/architecture/HUB_PET_REGISTRATION.md), fora do escopo mínimo da Fase 4). O day-board devolve `is_first_grooming_visit` por pet.

34. **`034_alter_hub_grooming_sessions_paused_at.sql`** — coluna `paused_at` em `hub_grooming_sessions` para pausar/retomar atendimento (`PATCH` com `paused` + eventos `pause`/`resume` no backend). Ver [HUB_GROOMING_OPERATIONAL_PLAN.md](../../docs/architecture/HUB_GROOMING_OPERATIONAL_PLAN.md) (Fase 4).

35. **`035_create_hub_financial_core.sql`** — `hub_receivables`, `hub_receivable_lines`, `hub_financial_adjustments`, `hub_payments`, `hub_cash_sessions`, `hub_cash_movements`. Ver [HUB_FINANCIAL_MODEL.md](../../docs/architecture/HUB_FINANCIAL_MODEL.md).

36. **`036_alter_hub_financial_waive_quote_billing.sql`** — `billing_waived_at` / `billing_waive_reason` em `hub_grooming_sessions` e `hub_encounters`; `billing_state` e waive em `hub_quotes`. Executar depois do item 35 e das tabelas de grooming (31) e encounters (25).

37. **`037_create_hub_expenses.sql`** — `hub_expenses` (despesas por unidade; dashboard e fluxo de caixa). Executar depois do item 35. Ver [HUB_FINANCIAL_IMPLEMENTATION_PLAN.md](../../docs/architecture/HUB_FINANCIAL_IMPLEMENTATION_PLAN.md) (Fase 2).

38. **`038_create_hub_commission_rules.sql`** — `hub_commission_rules` (comissão por `hub_service_type_id`: `percent_of_sale` ou `fixed_per_sale`; soft delete). Executar depois dos itens 3 e 35. API: `GET|POST /api/hub/finance/commission-rules`, `PATCH|DELETE …/commission-rules/:id`, `GET …/commission-preview`. Ver [HUB_FINANCIAL_MODEL.md](../../docs/architecture/HUB_FINANCIAL_MODEL.md) (comissões). Estendido pelo item **160** (produto).

39. **`039_create_hub_comandas.sql`** + **`039a_create_hub_comanda_items.sql`** — Comandas operacionais (checkout) por origem (`appointment`, `grooming_session`, `quote`, `encounter`, …) e itens faturáveis. Executar depois do núcleo financeiro (35), pets/tutores e tabelas de origem (agenda, grooming, orçamentos, clínica).

40. **`040_alter_hub_receivables_comanda_and_unique.sql`** — Coluna `comanda_id` em `hub_receivables` e ajuste de índice único por origem (legado sem comanda). Executar depois dos itens 35 e 39.

41. **`041_alter_hub_receivable_lines_comanda.sql`** — Colunas `comanda_id`, `comanda_item_id`, `pet_id` em `hub_receivable_lines`. Executar depois do item 40.

42. **`042_alter_hub_receivable_lines_product.sql`** — Suporte a linhas de produto no recebível (se ainda não aplicado na base). Executar depois do item 35 e do inventário (8).

43. **`043_alter_hub_quote_pets_hub_pet_id.sql`** — Ligação `hub_quote_pets.hub_pet_id` após conversão de orçamento. Executar depois do item 21/22.

44. **`044_create_hub_customer_credit_movements.sql`** — Movimentos de crédito do tutor e inclusão de `customer_credit` como método de pagamento. Executar depois do item 35.

45. **`045_create_hub_packages_and_subscriptions.sql`** — Pacotes de serviços e assinaturas (`hub_packages`, saldos, `hub_subscriptions`). Executar depois de tutores e tipos de serviço.

46. **`046_alter_hub_appointments_billing_waive.sql`** — Waive de cobrança em agendamentos (se aplicável à base).

47. **`047_alter_hub_roles_groomer_finance.sql`** — Papéis/permissões (ex.: groomer, financeiro) no Hub.

48. **`048_alter_hub_appointments_checked_in_status.sql`** — Adiciona status `checked_in` (paciente chegou à recepção e aguarda na fila) ao CHECK de `hub_appointments.status`. Executar depois de `012_create_hub_appointments.sql`. Habilita a máquina de estados do fluxo de agenda operacional: `confirmed → checked_in → in_progress (encounter criado) → done`.

49. **`049_alter_hub_comandas_prepaid.sql`** — `payment_timing` em `hub_payments` (`on_checkout` | `advance`) e `financial_status` em `hub_comandas` (`open` | `awaiting_balance` | `balanced`). Executar depois dos itens 35, 39 e 44 (pagamentos/comandas/crédito).

50. **`050_alter_hub_comandas_cancellation_resolution.sql`** — Pendência e resolução financeira após cancelamento operacional com pagamento antecipado (`cancellation_*` em `hub_comandas`, fila no Caixa). Executar depois do item 49.

50b. **`050b_alter_hub_comandas_finance_handoff.sql`** — Coluna `finance_handoff_at` em `hub_comandas` (preenchida no checkout `leave_pending`; bloqueia edição no Caixa). Executar depois do item 49.

52. **Módulo Hotel & Creche — Fase 4 (capacidade por unidade)**:
    - **`052_create_hub_unit_boarding_settings.sql`** — `hub_unit_boarding_settings` (vagas hotel, cães por turno creche, horário-limite de checkout; NULL = sem limite). Executar depois do item 51.

51. **Módulo Hotel & Creche — Fases 2 e 3** (reservas, diárias e relatório diário):
    - **`051_create_hub_boarding_reservations.sql`** — `hub_boarding_reservations` (reserva/estadia por pet; índice único parcial por agendamento; `mode` hotel/daycare; `status` reserved/checked_in/checked_out/cancelled/no_show; `daily_rate_cents`; soft delete) + `hub_boarding_daily_logs` (relatório diário: alimentação, medicação, passeios, humor, notas; índice único por reserva × data).
    - Plano completo: [`HUB_BOARDING_OPERATIONAL_PLAN.md`](../../docs/architecture/HUB_BOARDING_OPERATIONAL_PLAN.md).

52. **`052a_create_hub_message_logs.sql`** — Log de tentativas de comunicação com tutores (Epic 9 — WhatsApp click-to-chat e notificações in-app). Tabela `hub_message_logs` com `channel` (`whatsapp_link` | `in_app`), `template_key`, referências a tutor/pet/staff. Não armazena conteúdo de mensagens. Executar depois de tutores e pets.

53. **`053_alter_notifications_hub_types.sql`** — Amplia o CHECK de `notifications.type` para incluir tipos Hub (`hub_pet_ready`, `hub_pet_on_the_way`) e tipos já em uso no TypeScript mas ausentes do SQL original (`demand_invite`, `invite_accepted`, `invite_rejected`, `check_in`, `report_submitted`, `report_approved`). Executar depois de `create_notifications_system.sql` (Vet).

54. **`054_alter_hub_clinic_settings_message_templates.sql`** — Adiciona coluna `message_templates jsonb NOT NULL DEFAULT '{}'` em `hub_clinic_settings`. Permite que cada clínica personalize os textos pré-preenchidos dos links WhatsApp (`pet_ready`, `pet_on_the_way`, `appointment_reminder`). Executar depois de `016_create_hub_clinic_settings.sql`.

55. **`055_create_hub_service_group_checklist_templates.sql`** — Templates de checklist operacional por grupo de serviço (`hub_service_group_checklist_templates`). Migra dados de `hub_grooming_checklist_templates` (nível clínica) para `banho_tosa`. Executar depois dos itens 17 e 32.

56. **`056_alter_hub_clinic_settings_accepted_payment_methods.sql`** — Coluna `accepted_payment_methods text[]` em `hub_clinic_settings` (formas de pagamento aceitas no checkout e registro de pagamentos; default = todos os 7 métodos). Executar depois do item 54.

57. **`057_alter_hub_boarding_reservations_billing.sql`** — Colunas `billing_waived_at` / `billing_waive_reason` em `hub_boarding_reservations`; CHECK `hub_comandas.origin_type` e `hub_receivables.source_type` passam a incluir `boarding_reservation`. Executar depois dos itens 51–52 e do núcleo financeiro (itens 35–39).

58. **`058_alter_hub_prescription_items_mvp_fields.sql`** — Campos MVP de medicamento (`presentation`, `concentration`, `quantity`, `posology`) e `administration` em `hub_prescription_items`. Executar depois do item 10 (`025i_create_hub_prescriptions_vaccinations.sql`).

59. **`059_alter_hub_prescriptions_guardian_status.sql`** — `guardian_id` e status `issued` em `hub_prescriptions`. Executar depois do item 58.

60. **`060_alter_hub_prescription_documents_validation.sql`** — Colunas de validação pública (`validation_code`, `public_token`, `snapshot`, `content_hash`, `document_status`, revogação) em `hub_prescription_documents`. Executar depois do item 59 e de `025o_create_hub_prescription_documents.sql`.

61. **`061_create_hub_prescription_document_events.sql`** — Tabela `hub_prescription_document_events` (auditoria created/viewed/pdf_downloaded/revoked). Executar depois do item 60.

62. **`062_alter_hub_clinic_settings_prescription_defaults.sql`** — Coluna `prescription_defaults jsonb` em `hub_clinic_settings` (validade padrão da receita). Executar depois do item 54.

63. **`063_alter_hub_clinical_exams_referral.sql`** — Campos de solicitação de exame (`guardian_id`, `urgency`, `clinical_indication`, `fasting_required`, `collection_instructions`, `document_status`). Executar depois de `025p_create_hub_clinical_exams.sql`.

64. **`064_create_hub_clinical_exam_order_documents.sql`** — Documentos validáveis de solicitação de exame (`EX-XXXX-XXXX`) + eventos de auditoria. Executar depois do item 63.

65. **`065_create_hub_clinical_specialist_referrals.sql`** — Encaminhamentos a especialista. Executar depois do núcleo clínico (exames/atendimentos).

66. **`066_create_hub_clinical_specialist_referral_documents.sql`** — Documentos validáveis de encaminhamento (`RF-XXXX-XXXX`) + eventos. Executar depois do item 65.

67. **`067_alter_hub_clinic_settings_exam_referral_templates.sql`** — `exam_order_defaults` e `specialist_referral_defaults` em `hub_clinic_settings`. Executar depois do item 54.

68. **`068_alter_hub_comandas_client_notes.sql`** — Coluna `client_notes` em `hub_comandas` (mensagem ao tutor no PDF/link público; distinta de `notes` interno). Executar depois do item 39.

69. **`069_alter_hub_comandas_finance_notes.sql`** — Coluna `finance_notes` em `hub_comandas` (observação interna do financeiro, separada de `notes` do caixa). Executar depois do item 39.

70. **`070_create_hub_comanda_events.sql`** — Tabela `hub_comanda_events` (timeline de itens adicionados, removidos e alterados na comanda). Executar depois do item 39.

71. **`071_alter_hub_encounters_operational_phase.sql`** — Coluna `operational_phase` em `hub_encounters` (fluxo Em exames / Retornou dos exames no consultório). Executar depois de `025b_create_hub_encounters.sql`.

82. **`082_create_hub_platform_subscriptions.sql`** — Assinatura SaaS do Hub: `hub_platform_plans`, `hub_platform_modules`, `clinic_hub_subscriptions`; seed do Programa Beta + módulos; backfill de clínicas existentes. Ver [HUB_PLATFORM_SUBSCRIPTION_PLAN.md](../../docs/architecture/HUB_PLATFORM_SUBSCRIPTION_PLAN.md).

83. **`083_alter_hub_pickup_stops_in_transit.sql`** — Adiciona status `in_transit` em `hub_pickup_stops` (pet a bordo / a caminho da clínica, exclusivo para coletas). Adiciona índice único para paradas soltas (`hub_pickup_route_id IS NULL`) por agendamento. Executar depois do item 12c.

94. **`094_alter_hub_partner_clinics_address.sql`** — Campos de endereço em clínicas parceiras (local de atendimento). Executar depois do item 93.

95. **`095_alter_hub_vaccination_records_price.sql`** — Coluna `price` em `hub_vaccination_records` (snapshot de venda para comanda). Executar depois de `025i_create_hub_prescriptions_vaccinations.sql`. Ver [`docs/onboarding/matilha-vacinacao-estoque.md`](../../docs/onboarding/matilha-vacinacao-estoque.md).

96. **`096_create_hub_report_email_schedules.sql`** — Tabela `hub_report_email_schedules` (envio semanal de relatórios por e-mail). Executar depois de `clinics` / `units`.

97. **`097_alter_hub_pets_health_profile.sql`** — Coluna `hub_pets.neutered` e tabela de auditoria `hub_pet_profile_changes` (ficha permanente de saúde/comportamento). Executar depois de `002` / `002a` (`hub_pets`) e `025g` (`hub_pet_clinical_flags`).

98. **`098_alter_hub_comandas_pet_id.sql`** — Coluna `hub_comandas.pet_id` (pet de contexto ao abrir comanda pelo perfil do pet / origem com um pet). Executar depois de `039_create_hub_comandas.sql` e `002` (`hub_pets`).

99. **`099_create_hub_special_prices.sql`** — Preços especiais por pet, tutor ou plano família (`hub_special_prices` + `hub_special_price_pets`), com aprovação e aviso de reajuste de catálogo; colunas `pricing_source` / `special_price_id` em `hub_appointment_services`. Executar depois de `003` (`hub_service_types`), `001`/`002` (tutores/pets) e `015` (`hub_appointment_services`).

100. **`100_create_hub_series_invoices.sql`** — Faturamento periódico de séries: colunas de cobrança em `hub_appointment_series`; tabelas `hub_series_invoices` + `hub_series_invoice_items`; amplia `hub_comandas.origin_type` com `series_invoice`. Executar depois de `013` e `039`.

101. **`101_alter_notifications_hub_ops_types.sql`** — Amplia `notifications_type_check` com os avisos operacionais internos do Hub (`hub_payment_due`, `hub_cancellation_pending`, `hub_stock_alert`, `hub_boarding_checkin`, `hub_boarding_checkout`), direcionados por área operacional via `hubNotifyStaff`. Executar depois do item 53.

102. **`102_create_hub_charge_bundles.sql`** — Cobrança agrupada: `hub_charge_bundles` + `hub_charge_bundle_items` (lote persistente com link/PDF públicos e histórico para baixa). Executar depois de `hub_receivables` e `hub_guardians`.

103. **`103_create_hub_prescription_lookups.sql`** — Catálogo de receita por clínica (`hub_prescription_lookups`: medication / presentation / use_route) + coluna `use_route` em `hub_prescription_items`. Independente do inventário. Executar depois de `025i` / `058`.

104. **`104_alter_hub_suppliers_manufacturers_party.sql`** — `hub_suppliers.party_name` (empresa ou pessoa que fornece) e ficha completa em `hub_manufacturers` (`party_name`, `tax_id`, `phone`, `email`, `notes`). Executar depois de `008_create_hub_inventory.sql`.

105. **`105_create_hub_encounter_medication_administrations.sql`** — Medicação aplicada na consulta: serviço cobrável + estoque/lote opcional, com snapshot de preço para a comanda. Executar depois de `025b`, `003`, `008` e `025i`.

106. **`106_alter_hub_service_types_encounter_application.sql`** — Coluna `is_encounter_application` em `hub_service_types` (serviços de aplicação na consulta no grupo Clínica). Executar depois de `003` / `004`.

107. **`107_alter_clinical_modules_billable_services.sql`** — Cobrança de cirurgia/internação: `hub_appointment_id` em `hub_surgeries`; tabelas `hub_surgery_services` e `hub_hospitalization_charges`; diária (`daily_hub_service_type_id`, `daily_unit_amount`, `daily_includes_medication`) em `hub_hospitalizations`. Executar depois de `025k`/`025l`/`025s`/`025t`, `003`, `012`/`015` e `008`.

108. **`108_alter_hub_service_types_variable_price.sql`** — `price_mode` (`fixed` | `variable`), `price_min` e `price_max` em `hub_service_types` (valor alterável na hora de cobrar, com faixa opcional e aprovação financeira). Executar depois de `003` / `005`.

109. **`109_alter_inventory_clinical_content.sql`** — `content_qty` / `content_unit` em `hub_inventory_items` (conteúdo por embalagem, ex.: 10 ml/frasco) e `quantity_unit` / `stock_qty` em `hub_encounter_medication_administrations` (snapshot do consumo clínico vs baixa convertida). Executar depois de `008` e `105`.

110. **`110_alter_hub_hospitalizations_appointment.sql`** — `hub_appointment_id` em `hub_hospitalizations` (espelho da admissão na agenda) + atualiza o comentário de `hub_surgeries.hub_appointment_id` (origem Agenda ou Consultório). Executar depois de `025k`/`025s`, `012` e `107`.

111. **`111_alter_grooming_extra_request.sql`** — `extra_request` em `hub_grooming_events` e tipo `hub_grooming_extra_request` em `notifications` (salão pede outro serviço, ex. desembolo; recepção pede autorização ao tutor). Executar depois de `031` e `101`.

112. **`112_alter_notifications_hub_pet_arrived.sql`** — Tipo `hub_pet_arrived` em `notifications` (pet desembarcou do leva e traz; recepção + módulo do agendamento pai). Executar depois do item 111 (ou 101 se 111 ainda não existir no ambiente).

113. **`113_create_hub_payables.sql`** — `hub_payables` (contas a pagar: honorário profissional, pendente/pago; origem `surgery` | `manual`). Separado de `hub_expenses` (despesa caixa). Executar depois dos itens 9, 25l/25t (cirurgias) e 37. Ver [HUB_FINANCIAL_MODEL.md](../../docs/architecture/HUB_FINANCIAL_MODEL.md).

114. **`114_alter_hub_staff_affiliation.sql`** — coluna `affiliation` em `hub_staff_members` (`internal` | `guest`). Convidado = cadastro leve / pontual; independente de `has_hub_access`. Executar depois do item 9.

115. **`115_alter_hub_payables_supplier.sql`** — `payee_supplier_id` em `hub_payables` (fornecedor do estoque como credor). Executar depois dos itens 113 e 8.

117. **`117_create_hub_payable_schedules.sql`** — contrato recorrente (`hub_payable_schedules`) e `source_type = recurrence` em `hub_payables`. Gera só o mês atual e o próximo. Executar depois dos itens 113 e 115.

118. **`118_alter_hub_payables_estimated_amount.sql`** — `amount_mode` (`fixed` | `estimated`) em `hub_payable_schedules` e `amount_confirmed` em `hub_payables`. No modo estimado, a competência nasce como previsão até a fatura ser informada. Executar depois do item 117.

119. **`119_alter_hub_platform_subscriptions_mercadopago.sql`** — Status `pending_payment`, colunas do Mercado Pago na assinatura da clínica e preços públicos de Essencial (R$ 149), Expansão (R$ 297) e Rede (R$ 497). Executar depois do item 82. Ajuste os centavos nesse arquivo antes de cobrar em produção.

120. **`120_create_hub_resources.sql`** — catálogo de recursos físicos por unidade e grupo (`hub_resource_group_settings`, `hub_resource_kinds`, `hub_resources`, `hub_service_type_resource_kinds`) e colunas `hub_resource_id` / `resource_released_at` em `hub_appointments`. Executar depois dos itens 3 e 12. Leva e Traz continua na frota.

121. **`121_create_hub_reception_handoffs.sql`** — fila de custódia da Operação da Recepção (`hub_reception_handoffs`). Não duplica o status de banho, clínica, hotel ou transporte. Sessões já prontas são reconciliadas ao abrir o quadro do dia, sem fechar o banho sozinhas. Executar depois dos itens 12, 31 e 51.

122. **`122_alter_hub_pickup_stops_failure_return.sql`** — desfecho da falha no Leva e Traz (`failure_outcome`, `failure_resolution`, `failed_at`, `return_stop_id`, `retry_appointment_id` em `hub_pickup_stops`) e tarefa `lt_falha` na recepção. Com pet a bordo, a falha gera retorno à clínica e a recepção decide entre tutor buscar ou novo Leva e Traz. Executar depois do item 121.

123. **`123_alter_hub_boarding_pricing_extras.sql`** — Hotel & Creche, preço de ponta a ponta: `hub_service_type_id`, `daycare_period` (`full_day` | `half_day`) e `rate_source` em `hub_boarding_reservations`; tabela `hub_boarding_extras` (adicionais cobrados como linhas próprias na comanda). Executar depois dos itens 51, 57 e 3. Ver [HUB_BOARDING_OPERATIONAL_PLAN.md](../../docs/architecture/HUB_BOARDING_OPERATIONAL_PLAN.md).

124. **`124_create_hub_boarding_care.sql`** — Ficha de cuidados do pet (`hub_pet_care_profiles`) e plano de cuidados da estadia (`hub_boarding_care_plans`, com estado herdado/confirmado/alterado/pendente por bloco e link do tutor). Executar depois do item 123.

125. **`125_create_hub_boarding_tasks.sql`** — Tarefas programadas (`hub_boarding_tasks`) e histórico de execuções (`hub_boarding_task_executions`). `hub_boarding_daily_logs` passa a ser só leitura. Executar depois do item 124.

126. **`126_create_hub_boarding_incidents_belongings.sql`** — Intercorrências (`hub_boarding_incidents`) e pertences com conferência de saída (`hub_boarding_belongings`). Executar depois do item 51.

127. **`127_alter_hub_boarding_daycare_recreation.sql`** — Turnos de creche, horários de recreação, capacidade de recreação e `overbooking_policy` (`warn` | `block`) em `hub_unit_boarding_settings`; `daycare_shift_key` em `hub_boarding_reservations`. Executar depois do item 52.

128. **`128_create_hub_boarding_spaces.sql`** — Acomodações com capacidade (`hub_boarding_spaces`) e `space_id` em `hub_boarding_reservations`. Executar depois do item 51.

129. **`129_create_hub_boarding_handoffs_tutor_reports.sql`** — Passagem de turno (`hub_boarding_shift_handoffs`) e histórico de relatórios ao tutor (`hub_boarding_tutor_reports`). Executar depois do item 51.

130. **`130_create_hub_boarding_media.sql`** — Bucket `hub-boarding-media` e tabela `hub_boarding_media` (fotos da estadia, da tarefa ou da intercorrência). Executar depois dos itens 125 e 126.

131. **`131_alter_hub_boarding_meal_slot_times.sql`** — `meal_slot_times` em `hub_unit_boarding_settings` (horário de cada período de refeição). Executar depois do item 52.

132. **`132_alter_boarding_reception_handoff.sql`** — Status `checkout_preparing` / `ready_for_handoff` e `handoff_ready_*` em `hub_boarding_reservations`; kind `saida_prevista` em `hub_reception_handoffs`; `block_exit_if_charge_pending` nas settings da unidade. Hotel/creche libera o pet; a recepção confirma a entrega e fecha o check-out. Executar depois dos itens 51, 52 e 121.

133. **`133_alter_hub_hospitalizations_billing.sql`** — `billing_waived_at` / `billing_waive_reason` em `hub_hospitalizations` (waive na fila sem cobrança do Caixa). Cobrança continua na comanda do encounter/appointment. Executar depois dos itens 25k/110.

134. **`134_alter_hub_payments_reversal_status.sql`** — Soft-reverse: `status` posted|reversed e metadados de estorno em `hub_payments`. Executar depois do item 35.

135. **`135_alter_hub_financial_adjustments_payment_link.sql`** — `payment_id`, `payment_reversal` vs `refund`, campos de reembolso efetivo. Executar depois do item 134.

136. **`136_alter_hub_payments_posting_kind.sql`** — Correção histórica (`posting_kind`, `correction_reason`, `idempotency_key`). Executar depois do item 134.

137. **`137_create_hub_cash_session_post_close_adjustments.sql`** — Ajustes pós-fechamento sem mutar snapshot da sessão. Executar depois dos itens 134–135.

138. **`138_alter_hub_receivables_competence_date.sql`** — `competence_date` nullable (sem backfill de `created_at`). Executar depois do item 35.

139. **`139_create_hub_finance_ledger_rpcs.sql`** — RPCs atômicos `hub_recalc_receivable_status` / `hub_reverse_payment`. Executar depois dos itens 134–138.

140. **`140_alter_hub_platform_plans_vet_solo_config.sql`** — Plano `vet_solo` (R$ 69, 1 área / 2 users), `plan_config` jsonb, Rede limitada a 10 unidades / 50 users. Executar depois do item 119. Não altera assinaturas beta existentes.

141. **`141_create_hub_hospitalization_med_plan.sql`** — Plano de medicação da internação: `hub_hospitalization_med_orders`, `hub_hospitalization_med_order_versions`, `hub_hospitalization_med_doses` + RPC `hub_complete_hospitalization_med_dose`. Executar depois dos itens 25k/25r/107. Domínio ≠ receita (`hub_prescriptions`).

142. **`142_create_hub_notification_prefs.sql`** — Preferências in-app por usuário/clínica (`hub_notification_prefs`: categorias `acoes` | `operacao` | `alertas`). Opt-out (sem linha = ligado). Usado em Meu perfil e filtrado por `hubNotifyStaff`. Executar depois do item 53 (tipos Hub em `notifications`).

143. **`143_alter_hub_customer_package_balances_status.sql`** — Coluna `status` (`pending` | `active` | `voided`) em `hub_customer_package_balances`. Sessões só usáveis com `active` (recebível de compra `paid`). Backfill de saldos com recebível aberto → `pending`. Executar depois do item 079 (balances).

144. **`144_alter_hub_payments_tendered_change.sql`** — `tendered_amount` / `change_amount` em `hub_payments` (troco estruturado; `amount` = receita). Backfill best-effort a partir de notes. Fechamento de caixa continua somando só `amount`. Executar depois do item 136.

145. **`145_alter_hub_package_balances_cancelled.sql`** — Status `cancelled` + colunas de auditoria do cancel comercial em `hub_customer_package_balances`. Cancel ≠ estorno. Executar depois do item 143.

146. **`146_fix_boarding_tasks_unique_on_conflict.sql`** — Índice único completo em `hub_boarding_tasks` (reserva, plan_key, task_date) para `ON CONFLICT` via PostgREST. Executar depois do item 125.

147. **`147_alter_hub_pickup_stops_delivery_boarding.sql`** — Embarque na devolução L&T: `boarded_at` / `boarded_by_staff_id` / `boarded_source` / `boarded_late` em `hub_pickup_stops` + `hub_custody_divergence_events` (ocorrência sem liberação autorizada). Executar depois dos itens 012c/083/092/121.

148. **`148_uniq_hub_hospitalizations_active_pet_bed.sql`** — Índices únicos para impedir internação ativa duplicada no mesmo pet ou leito. Executar depois de `025k` / `025s`.

149. **`149_alter_hub_pets_external_microchip.sql`** — Coluna `external_microchip` em `hub_pets` (microchip físico; distinto de `petmi_pet_id`). Executar depois de `002_create_hub_pets_and_pet_guardians.sql`.

150. **`150_alter_hub_cash_sessions_auto_close.sql`** — `auto_closed` em `hub_cash_sessions` + RPCs `hub_list_overdue_open_cash_sessions` / `hub_close_cash_session_atomic` (fechamento automático overdue à meia-noite SP). Executar depois dos itens 035, 044 e 136.

151. **`151_create_hub_clinic_public_profiles.sql`** — Landing pública opt-in da clínica: tabela `hub_clinic_public_profiles` (slug, hero, horários, redes, SEO, tema) + flags em `hub_service_types` / `hub_staff_members` (`show_on_public_profile`, blurbs/bio, ordenação). Executar depois dos itens 003 e 009.

152. **`152_alter_hub_public_profile_service_groups.sql`** — `services_display_mode` (`groups` | `services` | `both`) em `hub_clinic_public_profiles` + flags públicas em `hub_service_groups`. Executar depois dos itens 017 e 151.

153. **`153_alter_hub_clinic_settings_cupom_width.sql`** — `cupom_width_mm` (`58` | `80`, default `80`) em `hub_clinic_settings` para o cupom térmico de venda. Executar depois do item 16.

154. **`154_alter_hub_card_machine_fees.sql`** — `card_machine_fees` (jsonb) em `hub_clinic_settings` + snapshot `card_fee_rate_percent` / `card_fee_amount` / `net_amount` em `hub_payments` (taxas da maquininha crédito/débito por faixa de parcelas). Executar depois dos itens 056 e 035.

155. **`155_alter_hub_comandas_guardian_nullable.sql`** — permite `guardian_id` nulo em `hub_comandas` (venda avulsa sem tutor). Executar depois do item de criação de comandas.

156. **`156_backfill_appointment_service_sale_snapshots.sql`** — preenche `sale_amount_applied` nulo a partir do catálogo e repara itens/totais de comandas abertas que ficaram em R$ 0 por causa do snapshot ausente. Executar depois dos itens 015/019a.

157. **`157_alter_notifications_hub_series_ending.sql`** — amplia `notifications_type_check` com `hub_series_ending_soon` (série recorrente a renovar; aviso no sino + dashboard). Executar depois do item 112.

158. **`158_create_hub_inventory_item_changes.sql`** — tabela `hub_inventory_item_changes` (auditoria de custo, preço, mínimo, ativo, nome, soft-delete do item). Executar depois do item 008.

159. **`159_alter_hub_receivable_lines_product_cost.sql`** — `unit_cost_amount` em `hub_receivable_lines` (snapshot de custo na venda de produto para margem/COGS). Executar depois do item 042.

160. **`160_alter_hub_commission_rules_products.sql`** — unifica comissão: `hub_service_type_id` nullable + `hub_inventory_item_id`; CHECK de exatamente um alvo; índices únicos parciais por serviço e por produto. Executar depois dos itens 038 e 008. Ver [HUB_FINANCIAL_MODEL.md](../../docs/architecture/HUB_FINANCIAL_MODEL.md) (comissões).

167. **`167_alter_hub_reception_handoffs_no_consultorio.sql`** — kind `no_consultorio` em `hub_reception_handoffs` (pet já no consultório via encaixe/atendimento espelhado; informativo, sem ação de Chegada). Executar depois do item 132.

168. **`168_create_hub_clinical_term_templates.sql`** — Biblioteca de termos clínicos (`hub_clinical_term_templates`: PDF por clínica, categorias castração/anestesia/internação/eutanásia/outro). Arquivos no bucket `hub-clinical-files` em `{clinicId}/terms/…`. Executar depois de `clinics` + `moddatetime`.

169. **`169_alter_hub_pets_death.sql`** — óbito do animal: campos em `hub_pets`, desfecho em encounter/cirurgia, auditoria e RPCs. Independente de soft-delete. Executar depois do item 168.

171. **`171_alter_hub_commission_line_snapshot.sql`** — snapshot imutável de comissão em `hub_receivable_lines` (`commission_*` / `commission_accrued_at`) + `sold_by_staff_id` em `hub_comanda_items` (autoria de venda de produto). Relatório gerencial lê o snapshot; serviço → executor, produto → vendedor. Executar depois dos itens 160, 039a e 042.

172. **`172_hub_cash_refund_drawer_no_double_count.sql`** — anti double-count na gaveta: `financial_adjustment_id` em `hub_cash_movements` + `hub_return_receivable_product_lines` só faz Sangria em devolução parcial; ao zerar a venda, reverse do payment cash remove Entradas e anula sangrias de reembolso vinculadas. Executar depois do item 164.

175. **`175_alter_hub_commission_basis_per_unit.sql`** — adiciona `fixed_per_unit` ao CHECK de `hub_commission_rules.basis` e `hub_receivable_lines.commission_rule_basis` (valor fixo × quantidade da linha, com teto na base líquida). Executar depois dos itens 038 e 171.

176. **`176_alter_hub_report_email_schedules_auth.sql`** — coluna `suspension_reason` e status `suspended` em `hub_report_email_schedules` (revalidação de auth de agendamentos). Executar depois de `096_create_hub_report_email_schedules.sql`.

177. **`177_alter_hub_clinic_settings_multipet_pickup_billing.sql`** — `multipet_pickup_billing` (`per_visit` | `per_pet`, default `per_visit`) em `hub_clinic_settings` para cobrança de L&T em lote multi-pet. Executar depois do item 16.

178. **`178_alter_hub_appointment_series_invoice_discount.sql`** — `invoice_discount_percent` (0–100, default 0) em `hub_appointment_series` para desconto de cabeçalho na fatura mensal. Executar depois do item 100.

179. **`179_alter_hub_appointments_no_show_status.sql`** — inclui `no_show` (falta) no CHECK de `hub_appointments.status`. Executar depois do item 48.

180. **`180_hub_replace_appointment_services.sql`** — RPC `hub_replace_appointment_services(p_appointment_id, p_rows)` para substituir de forma atômica as linhas de `hub_appointment_services` no patch de agendamento/série. Executar depois do item 013 (e snapshots de preço em serviços). Sem esta função, editar agendamento falha com *schema cache*.

181. **`181_uniq_hub_open_presence_per_pet.sql`** — unicidade de presença clínica aberta por pet. Executar depois das entidades de encounter/internação/cirurgia relacionadas.

182. **`182_uniq_hub_receivable_lines_comanda_item_cover.sql`** — P2-05: coluna `covers_comanda_item` + índice único parcial por `comanda_item_id` (anti-corrida de checkout); trigger sincroniza reissue/`cancel_rebill`; unicidade de origem sem comanda passa a excluir `refunded`. Executar depois dos itens 041 e 174.

183. **`183_create_hub_assistant_oauth_and_actions.sql`** — Action Engine / ChatGPT MCP: `hub_assistant_connections`, OAuth codes/refresh, `hub_action_confirmations`, `hub_action_idempotency_keys`. Executar depois do item 182. Ver [HUB_ACTION_ENGINE_MCP_POC.md](../../docs/architecture/HUB_ACTION_ENGINE_MCP_POC.md).

185. **`185_alter_hub_commission_rules_service_group.sql`** — alvo `service_group` em `hub_commission_rules` (XOR com tipo/produto; índice único parcial; CHECK de slugs); amplia `commission_staff_source` com `planned_driver` (L&T provisório). Executar depois dos itens 160 e 171. Ver [HUB_FINANCIAL_MODEL.md](../../docs/architecture/HUB_FINANCIAL_MODEL.md) (comissões).

186. **`186_hub_checkout_comanda_bill.sql`** — P2-06: RPC `hub_checkout_comanda_bill` cria recebíveis + linhas + `sale_out` na mesma transação com `FOR UPDATE` nos lotes (anti-corrida da última unidade). A API exige a RPC em preprod/produção; fallback TS só em teste / `HUB_CHECKOUT_BILL_TS_FALLBACK=1`. Executar depois dos itens 008, 162 e 182.

187. **`187_alter_hub_clinical_term_templates_body_text.sql`** — termos clínicos por texto (`body_text`); `file_name`/`storage_path` opcionais (legado); tabelas `hub_clinical_term_documents` + `hub_clinical_term_document_events` (emissão com snapshot, sem link público nesta fatia). Executar depois do item 168.

188. **`188_alter_hub_clinical_term_templates_category_free.sql`** — remove CHECK fixo de `category`; permite categoria livre (1–80 chars) cadastrada na hora. Executar depois do item 168/187.

189. **`189_alter_hub_clinical_term_documents_proof.sql`** — termos emitidos: `notes` + vínculos (`hub_case_id` / cirurgia / internação) + `signed_attachment_id`; `hub_clinical_attachments.clinical_term_document_id`; evento `signed_uploaded`. Executar depois de 187 e 025j/025q.

190. **`190_create_hub_deworming_records.sql`** — registros de vermifugação clínica (`hub_deworming_records`) vinculados ao pet/atendimento/estoque.

191. **`191_alter_hub_clinical_timeline_deworming.sql`** — inclui `deworming` no histórico clínico (`hub_clinical_timeline_events`).

192. **`192_comment_hub_inventory_items_ean.sql`** — documentação de código de barras / EAN em `hub_inventory_items`.

193. **`193_alter_hub_deworming_records_source.sql`** — coluna `source` (`in_clinic` | `external`) em `hub_deworming_records`.

194. **`194_hub_financial_integrity_g03.sql`** — P0 Integridade Financeira (G-03, independente do Fiscal): FKs multi-tenant (`parent_receivable_id`, `payment_id` em `hub_customer_credit_movements`), `header_discount_applied`, tabela `hub_financial_idempotency_requests` (SHA-256 + payload mismatch), `ON DELETE RESTRICT` + trigger anti-hard-delete em `hub_receivable_lines` (via GUC transacional local, sem `pg_trigger_depth`), RPCs atômicas (`hub_add_receivable_line_atomic`, `hub_create_complementary_receivable_atomic`, `hub_remove_receivable_line_atomic`, `hub_cancel_receivable_atomic`, `hub_update_series_invoice_discount_atomic`, `hub_resolve_comanda_cancellation_atomic`, `hub_reverse_preventive_record_atomic`), correção de crédito 2x + `hub_net_paid_effective` em `hub_post_payment`/`hub_reverse_payment`/`hub_return_receivable_product_lines`, bloqueio de restock `sellable` em consumo clínico e restrição `service_role` em todas as RPCs financeiras. Diagnóstico somente leitura em `diagnostics/g03_financial_integrity_audit_readonly.sql`. Executar depois de 186, 190 e 193.

199. **`199_hub_g03_p0_update_guards_and_cutover.sql`** — follow-up P0 G-03: `hub_ops_flags` + `hub_assert_financial_writes_enabled` (trava de cutover sem redeploy), triggers anti-UPDATE destrutivo em `hub_receivable_lines` / snapshot de cabeçalho (`original_amount` / `net_amount_at_sale` / `header_discount_applied`), com bypass GUC local. **Não** aplica Fiscal. Executar depois de 194. Numeração **199** evita colisão com 195–198 reservados em `pending_approval_fiscal/`.

202. **`202_create_hub_recebe_addon_entitlements.sql`** — Add-on Petmi Recebe: seed `hub_platform_modules.recebe` + `clinic_hub_addon_entitlements` (+ events). Grant canônico por clínica (sem espelho em `enabled_modules`). Executar depois de 082.

203. **`203_create_hub_recebe_payment_core.sql`** — Config/secrets InfinitePay versionados, intents, allocations, provider_transactions, webhook inbox, exceptions. Executar depois de 035/102/202.

204. **`204_hub_allocate_provider_transaction.sql`** — RPC `hub_allocate_provider_transaction` reutiliza `hub_post_payment` (fees null). Executar depois de 194 e 203.

205. **`205_hub_comanda_settlement.sql`** — Settle atômico da comanda: `settlement_id`/`payment_transaction_id` em `hub_payments`, `settlement_effects_pending_at` em `hub_comandas`, `hub_comanda_settlement_state_hash`, `hub_settle_comanda`, `hub_apply_comanda_items_change`, `hub_set_comanda_status`, `hub_reverse_payment_transaction`, locks de comanda no allocate Recebe, UNIQUE de saldos de pacote por comanda. Executar depois de 194 e 204.

207. **`207_hub_platform_checkout_intents.sql`** — Fase 1A billing SaaS: `hub_platform_checkout_intents` (+ `entitlements_snapshot`) + `hub_platform_preapprovals`, claim atômico `hub_platform_claim_checkout_intent` (SECURITY DEFINER + `search_path=public`, EXECUTE só service_role), RLS sem policies para anon, partial unique de intent em voo, backfill não destrutivo. **Não** gera cobrança nem altera Fundadores. Executar depois de 119. Distinto de `hub_payment_intents` (Recebe).

208. **`208_hub_platform_billing_webhook_inbox.sql`** — Fase 1B: inbox MP SaaS, events, espelho de cobranças (`hub_platform_billing_payments`) com idempotência de vigência por `billing_period_key`. RLS service_role. Executar depois de 207. Distinto de `hub_payment_webhook_inbox` (Recebe).

209. **`209_hub_platform_billing_reconcile_and_audit.sql`** — Claim atômico da inbox (`hub_platform_claim_billing_inbox_item`), audit (`correlation_id`/`from_state`/`to_state`), `payment_outcome` (estorno/chargeback), `competence_source`, versão de status remoto no preapproval. Executar depois de 208.

210. **`210_hub_platform_access_grant_and_suspended.sql`** — Origem de acesso (`access_grant_*`), status `suspended`, `commercial_effects_status` nos pagamentos, `lease_generation` na inbox. Executar depois de 209. Não ativa restrições para clientes existentes.

211. **`211_hub_platform_contract_snapshots.sql`** — Snapshot contratual append-only + backfill v1. Procedência de preço (`price_provenance`); catálogo só como `catalog_hint_cents`. Ponteiros `current_contract_snapshot_id` / `pending_contract_snapshot_id`. Não cobra. Executar depois de 210.

212. **`212_hub_platform_contract_lifecycle_and_lease_rpc.sql`** — Verificações de preço auditáveis + RPC `hub_platform_apply_period_with_lease` (fence atômico lease↔vigência). Executar depois de 211.

213. **`213_hub_platform_commercial_proposals.sql`** — Propostas comerciais versionadas + itens (plano/módulo/extensão/capacidade). Aceite CADMIN aplica valor negociado sem cobrança MP automática. Executar depois de 212.

214. **`214_hub_capacity_locks_and_founder_flag.sql`** — Capacidade / locks e flag de fundador. Executar depois de 213.

215. **`215_hub_capacity_exclude_inactive_staff.sql`** — Capacidade exclui staff inativo. Executar depois de 214.

216. **`216_alter_hub_service_types_list_in_encounter_services.sql`** — Coluna `list_in_encounter_services` em `hub_service_types`: Serviços realizados independente de `is_encounter_application` (taxa de Medicação). Backfill: taxas só-Medicação ficam com `list_in_encounter_services = false`. Executar depois de 106.

217. **`217_create_hub_pet_photos_bucket.sql`** — Bucket Storage `hub-pet-photos` (upload de foto de perfil via `POST /api/hub/pets/:id/photo`). Executar depois de `033_alter_hub_pets_avatar_url.sql`.

218. **`218_hub_comanda_sale_date.sql`** — Data comercial da venda (`sale_date` + auditoria). Faturamento grava `competence_date`; settle aceita `payment_date` e correção histórica em dinheiro. Executar depois de 205 e 138.

219. **`219_alter_hub_clinic_settings_guardian_cpf_required.sql`** — Preferência `guardian_cpf_required` em `hub_clinic_settings` (default `true`). Permite tornar o CPF opcional no cadastro de tutor PF; CNPJ de empresa continua obrigatório na API. Executar depois de 016.

220. **`220_petmi_connect_phase2_security.sql`** — PetMi Connect Fase 2: confirmação humana, idempotência por payload e índices. Executar depois de 183.

221. **`221_hub_encounters_clinical_revision.sql`** — Revisão clínica de encounters independente de `updated_at`.

222. **`222_hub_assistant_clinical_drafts.sql`** — Rascunhos clínicos do assistente. Executar depois de 183 e 221.

223. **`223_hub_recebe_infinite_tap.sql`** — Canal InfiniteTap no Petmi Recebe: `channel` inclui `infinite_tap`, `slug` nullable, `capture_method` inclui `debit_card`, inbox `tap_return`/`tap_manual_confirm`, tabela `hub_payment_tap_handoffs`. Executar depois de 203.

240. **`240_hub_audit_logs_rls_hardening.sql`** — Hotfix P0: RLS em `audit_logs`, revoke de `PUBLIC`/`anon`/`authenticated`, `SELECT`/`INSERT` só para `service_role`. Não usar `239` (reservada localmente para H15). Em produção, aplicar este SQL de forma independente, sem promover `224`–`239`. Não desligar RLS nem restaurar `GRANT ALL` como rollback.

### Fiscal — rascunhos aguardando aprovação (`pending_approval_fiscal/`)

> **NÃO APLICAR** até GO formal de `ADR-F02` / `ADR-F03`. Numeração reservada **195–198** para não colidir com G-03 (194/199).

195–198 (pasta `pending_approval_fiscal/`): emitentes + vínculo temporal unidade→emitente; perfis fiscais + links tipados; obrigações/documentos/outbox/snapshots (com `header_discount_applied_cents`); cofre de certificados desacoplado. Ver `pending_approval_fiscal/README.md` e `docs/architecture/ADR_HUB_FISCAL_FUNDACAO.md`.
