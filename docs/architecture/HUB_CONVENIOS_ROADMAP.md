# Roadmap — Gestão de convênios veterinários

Fonte de verdade de fases, gates e branches. Testes: [HUB_CONVENIOS_TEST_MATRIX.md](./HUB_CONVENIOS_TEST_MATRIX.md).

**Nenhuma publicação está autorizada.** A Fase 0 foi encerrada e aprovada. A Fase 1A ficou autorizada apenas para implementação local, em branch própria. Homologação em staging, push e deploy continuam sem autorização.

Loop do Hub: [HUB_DEV_LOOP.md](./HUB_DEV_LOOP.md). Não misturar produto, deploy e matriz E2E no mesmo chat.

---

## Estratégia de branches

O ritual atual (`scripts/hub-git-staging.sh`) trabalha em `staging`. Esta frente é longa e paralela a Recebe e outras entregas.

**[Proposta]**

1. Fase 0: branch `docs/hub-convenios-fase0` a partir de `staging`, só documentação, merge em `staging` após revisão. Sem push sem autorização.
2. 1A, 1B e 1C: branches próprias (`fix/hub-operational-service-dedupe`, `fix/hub-comissao-executor`, `fix/hub-saldos-canonicos`), independentes, cada uma com gate e possibilidade de homologar sozinha.
3. Fase 2+: `feat/hub-convenios-*` por fase, rebase frequente em `staging`.
4. Não desenvolver convênio em worktree de Recebe/Mercado Pago.
5. Não promover a `main` nesta frente sem aceite de staging.
6. Working tree de outras frentes não se descarta nem se mistura.

Estado no início da Fase 0: `staging` = `origin/staging` = `efa3bdab`, working tree limpa. Worktrees paralelos existem (Recebe, Infinity Pay, hotfixes prunable).

---

## Fase 0 — Documentação e arquitetura

**Encerrada e aprovada em 23/12/2026.** Entregáveis: este conjunto de documentos. Gate G0: GO documental. Sem código de aplicação nesta fase. D01–D08 aprovadas. T01–T12 e E01–E06 permanecem abertas.

## Fase 1A — Deduplicação operacional

Independente. Gate próprio. Publicável sozinha após aceite. Implementação local autorizada em `fix/hub-operational-service-dedupe`.

Entregáveis: testes de caracterização; identidade canônica; correção dos três pontos; regressão particular.

Critérios de aceite: seção “Proposta da Fase 1A” abaixo.

Rollback: reverter o commit da correção; testes de caracterização permanecem.

Complexidade: M.

## Fase 1B — Comissão e executor

Independente. Não bloqueia 1A.

Entregáveis: faturamento e handoff sem `COMMISSION_EXECUTOR_REQUIRED`; pendência de atribuição; backfill sem duplicar; auto-close sem falhar por executor.

Aceite: `leave_pending`, cobrança direta, `receive_now`, caixa manual e automático passam sem executor; comissão regularizada depois aparece uma vez no relatório; clínica sem regra de comissão inalterada.

Rollback: restaurar o gate anterior só com feature flag se a correção precisar de kill switch; preferir correção direta por ser independente de convênio.

Complexidade: M.

## Fase 1C — Consistência financeira

Independente, **pré-requisito da Fase 2**.

Entregáveis: fórmulas canônicas; lista = detalhe no pago líquido; bundle com refund de linha; contratos documentados.

Aceite: mesmos números no detalhe, lista, bundle e aging para o particular; refund de linha reduz saldo em todos esses consumidores.

Rollback: reverter unificação; não misturar com parcelas.

Complexidade: M.

## Fase 2 — Fundação de múltiplos pagadores

Depende de 1C. 1A deve estar aceita antes de operação com vários procedimentos no mesmo serviço; a fundação de schema pode começar depois de 1C.

Entregáveis: responsáveis, parcelas, unique por parcela tenant-aware, saldos separados, concorrência, histórico particular = 100% tutor.

Aceite: particular inalterado; impossível duas coberturas da mesma parcela; soma fecha o comercial; complementar órfão não é usado para rateio.

**Não ligar faturamento de convênio.**

Rollback: flag de exposição off; schema aditivo permanece; particular continua no caminho antigo até a contração aprovada.

Complexidade: XL.

## Fase 3 — Catálogo e convênios

Pode paralelizar com a Fase 2 se não houver faturamento de convênio.

Entregáveis: disponibilidade reversível; operadoras; planos; tabelas; vínculos; pet; versionamento.

Aceite: serviço Petlove sem particular; depois habilitar particular a R$ 180 sem duplicar; zero não significa indisponível; clínica sem convênio não vê UI nova.

Complexidade: L.

## Fase 4 — Importação

Depende de 3 e de bucket privado (D08).

Entregáveis: CSV, Excel, PDF Petlove, prévia, lote, atualização, auditoria.

Aceite: nada é vinculado sem confirmação; preço particular intacto; reimportar o mesmo arquivo é idempotente; PDF da Thalita extrai 19 procedimentos sem OCR.

Complexidade: L.

## Fase 5 — Operação clínica

Depende de 1A, 3 e snapshots. Pode capturar modalidade antes da 6 **somente** se o checkout de convênio continuar bloqueado.

Aceite: atendimento misto; vários procedimentos no mesmo serviço; plano só sugere; histórico não muda com tabela nova.

Complexidade: L.

## Fase 6 — Comanda e cobrança

Depende de 2, 1B, 1C, 5.

Entregáveis: recebíveis por responsável; pública; Recebe; checkout; settle; comissão única; estoque único; caixa; auto-close; cancelamento e estorno.

Aceite: tutor quitado e operadora pendente não gera cobrança nem inadimplência do tutor; pública não vaza repasse; estoque e comissão uma vez.

Complexidade: XL.

## Fase 7 — Repasses e faturamento

Depende de 6. NF externa, sem gate fiscal.

Aceite: lote não baixa título; pagamento posterior baixa; recusa não vai ao tutor; arquivo privado.

Complexidade: L.

## Fase 8 — Homologação e rollout

Depende das fases liberadas. Staging por SHA. Clínica piloto. Sem produção nesta autorização.

Complexidade: L.

---

## Dependências

```text
1A ─┐
1B ─┼─ independentes entre si; 1C obrigatória antes da 2
1C ─┘
2 ───────────────► 6 ─► 7 ─► 8
3 ─► 4
3 ─► 5 ─► 6
1A ─► 5 (vários procedimentos no mesmo serviço)
```

E01–E06 não bloqueiam 0, 1A, 1B, 1C. E01 bloqueia regra comercial fixa da Petlove, não o modelo A–D configurável.

---

## Rollout e rollback

- Expor UI de convênio só com cadastro + flag (T10)
- Clínica sem convênio: caminho particular
- Obrigação já faturada nunca some por flag ou downgrade
- Rollback de UI: desligar exposição; ledger permanece
- Rollback de 1A/1B/1C: revert da fatia, sem misturar com Fase 2
- Sem migration destrutiva sem plano de recuperação
- Sem backfill financeiro automático

---

## Proposta da Fase 1A (não iniciar agora)

### Objetivo

Corrigir a deduplicação para identidade da execução, preservando a proteção contra cobrança duplicada entre agenda, clínica e comanda.

### Identidade canônica proposta (T03)

Ver [HUB_CONVENIOS_ARCHITECTURE.md](./HUB_CONVENIOS_ARCHITECTURE.md) §5.

### Comportamento atual **[Código]**

- `findAppointmentServiceDedupe(appointmentId, serviceTypeId)` busca a **primeira** linha da agenda daquele tipo (`order_index`, `limit 1`). Consulta e cirurgia chamam isso ao lançar o mesmo tipo.
- Unique `uniq_hub_encounter_services_appt_svc` / `uniq_hub_surgery_services_appt_svc`: uma linha da agenda só é adotada uma vez. Se a segunda execução do mesmo tipo tentar adotar a primeira linha já adotada, o insert pode falhar ou a segunda execução perde identidade própria.
- `applyEncounterServiceLinesToComandaItems` e `applySurgeryServiceLinesToComandaItems`: removem espelho da agenda pelo `origin_id` **ou** pelo `hub_service_type_id`; depois pulam a segunda linha clínica do mesmo tipo (`seenTypeIds`).
- `loadSurgeryLines` em `hubSurgeryFromAppointment.ts`: `seen` por `hub_service_type_id`; a segunda linha cirúrgica da agenda some do espelho.
- Sync da comanda já evita duplicar origem faturada por `origin_type:origin_id`. **[Schema]** não há unique em `hub_comanda_items (comanda_id, origin_type, origin_id)`.

### Primeira entrega

1. Testes de caracterização do comportamento **atual** (devem falhar no desejo de produto e passar no hoje, documentando o bug):
   - dois serviços iguais na agenda; lançar o mesmo tipo na consulta duas vezes; a segunda não pode adotar a primeira linha nem sumir
   - merge da comanda com dois `encounter_service` do mesmo tipo
   - merge cirúrgico idem
   - `loadSurgeryLines` com dois serviços cirúrgicos iguais na agenda
   - re-sync da mesma `origin_id` não duplica item
   - adoção explícita `hub_appointment_service_id` continua evitando duas cobranças
2. Correção mínima:
   - `findAppointmentServiceDedupe` deixa de escolher “o primeiro do tipo”; só adota linha da agenda ainda não adotada, de preferência a correspondência explícita
   - merge deixa de remover/pular por `hub_service_type_id`; usa `origin_id` / `hub_appointment_service_id`
   - espelho cirúrgico deixa de `seen` por tipo e preserva `hub_appointment_service_id` se ainda não estiver na ficha
3. Unique de aplicação/schema para `(comanda_id, origin_type, origin_id)` onde origem existir — só depois dos testes; avaliar impacto em itens manuais sem origem
4. Sem UPDATE/DELETE histórico
5. Regressão: consulta + hemograma; cirurgia que substitui espelho da agenda; internação; particular E2E filtrado

### Critérios de aceite da Fase 1A

- Dois curativos no mesmo serviço geram duas linhas clínicas e dois itens de comanda
- Sincronizar de novo não cria terceiro item nem segunda cobrança
- Agenda com um serviço e consulta que adota essa linha continua gerando uma cobrança só
- Cirurgia espelhada da agenda não perde a segunda linha do mesmo tipo
- Unique de adoção da linha da agenda permanece
- Testes novos de caracterização passam a exigir o comportamento correto
- Regressão particular (unitário + PG se houver + E2E filtrado) verde
- Nenhum dado histórico reescrito
- Sem mudança de convênio, saldo ou fiscal

### Fora da 1A

Parcelas, convênio, comissão, fórmulas 1C, importação, UI nova.

---

## Complexidade relativa

| Fase | Complexidade |
|------|----------------|
| 0 | M (documental) |
| 1A | M |
| 1B | M |
| 1C | M |
| 2 | XL |
| 3 | L |
| 4 | L |
| 5 | L |
| 6 | XL |
| 7 | L |
| 8 | L |
