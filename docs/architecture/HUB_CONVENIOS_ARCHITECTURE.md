# Arquitetura — Gestão de convênios veterinários

Fonte de verdade arquitetural. Invariantes financeiros: [HUB_CONVENIOS_FINANCIAL_INVARIANTS.md](./HUB_CONVENIOS_FINANCIAL_INVARIANTS.md). Decisões: [HUB_CONVENIOS_DECISIONS.md](./HUB_CONVENIOS_DECISIONS.md).

**Status:** Fase 0 encerrada e aprovada. Nomes físicos são preliminares (T02). Fundação de convênios, múltiplos pagadores e catálogo reversível ainda não estão implementados. A Fase 1A implementou localmente a identidade operacional da execução (T03).

---

## 1. Arquitetura atual

**[Schema]** Catálogo em `hub_service_types` por clínica. Preço particular em `sale_amount` / `pricing_matrix` / `price_mode`.

**[Schema]** Operação clínica ancora no serviço. Comanda (`hub_comandas` + `hub_comanda_items`) é o consumo. Faturamento gera `hub_receivables` 1:N e `hub_receivable_lines`. Pagamento liquida o recebível.

**[Schema]** Índice 182: uma cobertura ativa por item de comanda.

**[Código]** Não há convênio, plano do pet, tabela de operadora nem pagador que não seja o tutor.

**[Código]** Catálogo e settings são da clínica. Caixa, comanda e recebível podem ter `unit_id`. Relatórios financeiros filtram unidade.

**[Código]** API usa service role; isolamento operacional depende de membership + `clinic_id`. Tabelas novas de Recebe/Fiscal já nascem com RLS.

**[Código]** Deduplicação atual usa o tipo em `findAppointmentServiceDedupe`, no merge da comanda e em `loadSurgeryLines`. Adoção explícita da linha da agenda (`hub_appointment_service_id`) e unique parcial de adoção já existem e devem permanecer.

**[Código]** Detalhe da comanda usa pago líquido; lista soma posted bruto em `paid_total`; bundle do tutor faz `final − posted` sem refund de linha. Pública expõe totais comerciais e `line_total` por item.

## 2. Arquitetura proposta

Três camadas:

```text
Serviço Hub (operação)
    ↑ vínculo opcional na tabela, obrigatório para usar
Procedimento da operadora (comercial, versionado)
    ↓ snapshot na linha clínica / item da comanda
Item único da comanda
    ↓ 1..N parcelas
Recebíveis do ledger atual (tutor e/ou operadora)
```

Cadastro e importação podem existir sem faturar convênio. Faturamento de convênio só depois da Fase 2 e dos consumidores da Fase 6.

## 3. Modelo conceitual e físico preliminar

### Catálogo (T01)

**[Proposta]** Não mudar a nullability de `sale_amount` nesta decisão.

Persistência candidata, ainda aberta:

- `private_enabled boolean NOT NULL DEFAULT true` — serviços atuais permanecem particulares
- `private_price_configured boolean NOT NULL DEFAULT true` — distingue “sem preço” de gratuito
- `sale_amount`, `price_mode`, `pricing_matrix` continuam sendo o preço particular
- desligar particular não zera esses campos

Estados:

| Estado | `private_enabled` | preço |
|--------|-------------------|--------|
| Particular desabilitado | false | preservado, ignorado na operação particular |
| Sem preço configurado | true | `private_price_configured = false` |
| Gratuito | true | configurado, modo fixo, valor 0 |
| Fixo / variável / matriz | true | regras atuais |

### Convênio

**[Proposta]** Tabelas ilustrativas, todas com `clinic_id` e unique `(clinic_id, id)`:

- `hub_insurers` — operadora na clínica, CNPJ, faturamento, ativo, regra de coparticipação, previsão, NF, periodicidade
- `hub_insurer_plans`
- `hub_insurer_unit_overrides` — só o que variar por unidade (T06)
- `hub_insurer_price_tables` — versão, vigência, arquivo privado, situação
- `hub_insurer_procedures` — nome original, código externo opcional, regras, disponibilidade, `hub_service_type_id` nulo até o vínculo
- `hub_insurer_procedure_prices` — dimensões da operadora (espécie/porte dela), não a matriz particular

### Pet

- `hub_pet_insurance_enrollments` — pet, convênio, plano, carteirinha, vigência, situação, observações; histórico por encerramento

### Operação

Snapshots nas linhas de agenda, consulta, cirurgia, internação, orçamento e item de comanda: modalidade, convênio, plano, procedimento, valores, regra, coparticipação, previsão, referência externa.

### Financeiro

- responsável: `party_kind` `guardian` \| `insurer`, extensível depois
- `hub_comanda_item_payer_shares` — item, responsável, valor, situação
- linha de recebível aponta para a parcela
- recebível da operadora **não** usa tutor fictício; `guardian_id` nulo + responsável operadora

### Faturamento externo

- `hub_insurer_billing_batches` — agrupamento, competência, valores aprovados, NF externa, anexos privados
- lote não altera status de recebível

## 4. Relacionamentos e constraints

- procedimento, tabela, serviço e pet da mesma clínica
- vários procedimentos → um serviço; um procedimento → no máximo um serviço
- procedimento sem serviço: permitido na tabela, proibido no atendimento
- soma das parcelas ativas = valor comercial do item
- uma parcela ativa → no máximo uma linha cobrindo
- unique tenant-aware, no padrão 194
- lote de faturamento da operadora não entra em `hub_charge_bundles` de tutor
- arquivo privado referencia clínica (e unidade quando couber)

Particular histórico: parcela implícita 100% tutor. Sem backfill financeiro automático de valores; a parcela implícita, se necessária, é expansão compatível a detalhar na Fase 2, com plano de recuperação.

## 5. Contratos

### Identidade da execução (T03, Fase 1A)

**[Código]** Implementado localmente na Fase 1A. A identidade canônica da execução cobrável é a linha de origem, não o tipo:

| Camada | Identidade |
|--------|------------|
| Catálogo | `hub_service_type_id` (não identifica execução) |
| Agenda | `hub_appointment_services.id` |
| Consulta | `hub_encounter_services.id` |
| Cirurgia | `hub_surgery_services.id` |
| Comanda | `(origin_type, origin_id)` |
| Adoção agenda ↔ clínica | `hub_appointment_service_id` explícito |

Regras implementadas:

- duas linhas com o mesmo `hub_service_type_id` são execuções distintas, salvo adoção explícita da mesma linha da agenda
- `findAppointmentServiceDedupe` adota a próxima linha da agenda ainda não adotada daquele tipo
- o merge da comanda substitui o espelho da agenda só pelos IDs adotados; reinsere cada linha clínica pelo `origin_id`
- o espelho cirúrgico preserva todas as linhas da agenda e grava `hub_appointment_service_id`
- re-sync da mesma origem não cria segundo item; o ID do item da comanda não sobrevive à sync, o ID de origem sim
- unique atual de adoção (`uniq_hub_*_appt_svc`) permanece; corrida no unique retenta a próxima linha livre e, se não houver, grava execução sem adoção
- pareamento histórico só ocorre quando resta exatamente uma linha da agenda e exatamente uma execução clínica sem vínculo para o mesmo tipo e pet; pareamento ambíguo não associa automaticamente
- na Fase 1A.3, grupo histórico ambíguo não empilha espelho da agenda com linha clínica sem vínculo: as linhas da agenda permanecem e a linha clínica ambígua fica fora da comanda até revisão; se a linha clínica já estiver faturada, o espelho novo da agenda daquele tipo/pet não entra
- unique de origem na comanda **não** foi criado. PostgreSQL local mostrou que o RPC G-04, sozinho e sem hash, pode repetir a mesma origem. A sync da aplicação passou a enviar `hub_comanda_settlement_state_hash` e a retentar em `BALANCE_CHANGED`. Unique continua desnecessário neste recorte se o caminho da aplicação for o único escritor de rebuild; compatibilidade de unique com duplicatas históricas em staging/produção não foi verificada
- `hub_replace_appointment_services` continua delete+insert. No patch, se a lista mantém quantidade e tipo por `order_index`, os IDs são atualizados no lugar. Inclusão, remoção ou troca de tipo ainda recria IDs
- `hub_appointment_services` não tem `clinic_id`; o isolamento segue o agendamento e o `clinic_id` dos chamadores

Alternativas descartadas: dedupe só por tipo; identidade por nome, valor, posição no array ou timestamp; nova entidade global de execução.

### API pública da comanda

Allow-list nova: só visão do tutor. Proibido vazar negociado, repasse, saldo da operadora e divergência interna. Detalhe em invariantes.

### Recebe

Cobra só saldo elegível do tutor.

## 6. Dependências internas

- 1A antes de vários procedimentos no mesmo serviço
- 1B independente, mas convênio não pode duplicar comissão
- 1C antes de múltiplos pagadores
- Fase 2 antes de faturar convênio
- Fase 3/4 podem andar em paralelo à 2 se a UI de faturamento de convênio permanecer desligada
- Fase 5 não cobra convênio antes da 6
- Fase 7 usa recebíveis já separados
- Fiscal integrado: fora; gates intactos

## 7. Alternativas descartadas

Ver [HUB_CONVENIOS_DECISIONS.md](./HUB_CONVENIOS_DECISIONS.md).

## 8. Compatibilidade

- Serviços atuais: particular ligado e preço configurado
- Zero continua gratuito/cortesia
- Clínicas sem convênio: mesmos totais de hoje, após 1C as fórmulas canônicas devem coincidir com o particular
- RPC atual continua aceitando grupo só tutor
- Sem correção retroativa de duplicatas históricas na 1A sem aprovação

Migrations futuras: expansão → transição → backfill só se aprovado → contração só com recuperação. Nada destrutivo sem plano.

## 9. Segurança

- `clinic_id` em todas as tabelas novas; FK composta
- RLS fail-closed nas tabelas novas; grants só service role nas RPCs
- permissões: reusar clínico/financeiro ou criar chaves (T07)
- arquivos em bucket privado; URL assinada; MIME + magic number; limite de tamanho; path com `clinic_id`
- entitlement `clinic` para operação nova
- auditoria de importação, vínculo, coparticipação, previsão, faturamento, baixa e estorno

Risco separado: buckets clínicos públicos atuais. Fora desta frente.

## 10. Importação

Adapters: cadastro manual, CSV, Excel, PDF Petlove no layout da Thalita.

PDF de referência disponível na Fase 0 em `~/Downloads/Dra. Thalita Souza.pdf`, fora do Git. Extração determinística: texto nativo, `R$ 00,00`, 7 colunas. Sem OCR/IA obrigatórios.

Pipeline: upload privado → extração canônica → prévia → sugestão → confirmação humana → ativação parcial → versão nova com diff. Idempotência por hash do arquivo + clínica + convênio.

Mapa de portes Petlove ↔ Hub: T05, confirmação humana.

## 11. Experiência e código atual a reutilizar

Configurações: `packages/hub-ui/src/pages/configuracoes/`. Serviços, pet, agenda, atendimento, comanda, Financeiro já existem. Não criar item principal novo sem aprovação.
