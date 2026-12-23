# Matriz de testes — Convênios veterinários

Fonte de verdade de testes e GO/NO-GO. Fases: [HUB_CONVENIOS_ROADMAP.md](./HUB_CONVENIOS_ROADMAP.md).

Durante o fix: unitário/integração do módulo, depois Playwright filtrado. Regressão completa só no gate, após SHA estável.

Não alterar teste para mascarar falha.

Camadas: **U** unitário · **PG** integração PostgreSQL · **C** contrato API · **K** concorrência · **E** E2E · **S** segurança · **H** homologação manual.

---

## Gates

| Gate | Quando | GO | NO-GO |
|------|--------|----|-------|
| G0 | Fim da Fase 0 | Docs revisados e aprovados; D01–D08 registrados | Qualquer código/schema alterado na Fase 0 |
| G1A | Fase 1A | Aceite da 1A no roadmap | Dedupe ainda por tipo; histórico reescrito. 1A.3: GO técnico local. 1A.4: homologação interrompida antes do push/deploy — API staging em `ea510025` (`main`), `origin/staging` em `efa3bdab` |
| G1B | Fase 1B | Faturar/caixa sem executor; comissão única no backfill | Qualquer bloqueio financeiro por executor |
| G1C | Fase 1C | Fórmulas canônicas iguais nos consumidores particulares | Lista ≠ detalhe; bundle ignora refund |
| G2 | Fase 2 | Unique por parcela; particular = 100% tutor | Índice 182 removido sem substituto |
| G6 | Fase 6 | Pública/Recebe só tutor; misto fecha caixa | Vazamento de repasse; estoque/comissão duplicados |
| G8 | Rollout | Piloto + regressão + rollback ensaiado | Gate fiscal avançado; staging SHA divergente |

---

## Cenários

| ID | Cenário | Esperado | Camada | Gate |
|----|---------|----------|--------|------|
| T-01 | Clínica sem convênios | UI e totais iguais aos de hoje | U E H | G1C G8 |
| T-02 | Clínica com convênios | UI nova só com cadastro ativo | E H | G8 |
| T-03 | Clínica sem comissão | Sem etapa nova de executor | U E | G1B |
| T-04 | Atendimento particular | Tutor 100%; fluxo atual | U PG E | G1A G2 G6 |
| T-05 | Serviço gratuito | Preço 0 cobrado como cortesia, particular ligado | U | Fase 3 |
| T-06 | Particular sem preço configurado | Não trata como grátis nem como zero implícito de convênio | U C | Fase 3 |
| T-07 | Particular desabilitado | Some da agenda/pública particular; preço preservado | U E | Fase 3 |
| T-08 | Reativar particular | Volta com o preço anterior | E | Fase 3 |
| T-09 | Serviço criado na importação | Nasce sem particular até o usuário habilitar | E | Fase 4 |
| T-10 | Criação em lote | Só após confirmação humana | E H | Fase 4 |
| T-11 | Serviço em vários convênios | Um serviço, N procedimentos/valores | PG E | Fase 3 |
| T-12 | Vários procedimentos no mesmo serviço | Duas linhas comerciais, um serviço | U PG E | G1A Fase 5 |
| T-13 | Repetição legítima de execução | Duas cobranças | U PG | G1A |
| T-14 | Repetição de sincronização | Uma cobrança | U PG K | G1A |
| T-15 | Convênio sem coparticipação | Sem campos extras; tutor 0; sem recebível zero | U E | Fase 6 |
| T-16 | Coparticipação inclusa (A) | Tutor + operadora = comercial | U | Fase 6 |
| T-17 | Coparticipação adicional (B) | Receita = repasse + coparticipação | U | Fase 6 |
| T-18 | Coparticipação da operadora (C) | Sem receita fictícia | U | Fase 6 |
| T-19 | Atendimento misto | Uma comanda; saldos separados | PG E | G6 |
| T-20 | Alterar coparticipação | Snapshot novo só se não faturado; histórico preservado | PG | Fase 5 |
| T-21 | Alterar previsão de repasse | `due_date` da parcela da operadora; pode ser nulo | PG | Fase 5 |
| T-22 | Atualizar tabela | Diff; vínculos confirmados ficam; preço particular intacto | PG E | Fase 4 |
| T-23 | Preservação histórica | Atendimento antigo não muda | PG | Fase 4–5 |
| T-24 | Tutor quitado, operadora pendente | Comanda encerra; pública/Recebe sem saldo; sem inadimplência do tutor | PG E | G6 |
| T-25 | Operadora quitada, tutor pendente | Caixa/Recebe cobram tutor | PG E | G6 |
| T-26 | Recebimento parcial | Residual correto por responsável | PG | G6 G7 |
| T-27 | Recebimento agrupado | Uma transação, vários recebíveis do mesmo responsável | PG | Fase 7 |
| T-28 | Cancelamento | Cobertura/parcelas coerentes | PG | G2 G6 |
| T-29 | Reemissão | Reabre só o recebível reemitido | PG | G2 |
| T-30 | Estorno | Ledger e comissão conforme T08 | PG | G6 |
| T-31 | Refund | Pago líquido em todos os consumidores | PG | G1C |
| T-32 | Ajuste financeiro | Não vira segundo pagador | PG | G6 |
| T-33 | Recusa parcial/total | Não transfere ao tutor; distingue contestação e perda | PG H | Fase 7 |
| T-34 | Comissão percentual | Uma vez, sobre comercial líquido | U PG | G6 |
| T-35 | Comissão fixa | Uma vez por item/unidade, não por parcela | U | G6 |
| T-36 | Executor ausente | Não bloqueia faturar, cobrar, caixa | U PG E | G1B |
| T-37 | Atribuição posterior | Preenche staff; não duplica valor | U PG | G1B |
| T-38 | Baixa de estoque | Uma vez por item/execução | PG | G6 |
| T-39 | Comanda pública | Sem negociado/repasse/saldo da operadora | C E | G6 |
| T-40 | PetMi Recebe | Cobra só `tutor_collectible` | C E | G6 |
| T-41 | Cobrança agrupada tutor | Só títulos do tutor; fórmula canônica | PG E | G1C G6 |
| T-42 | Fechamento manual | Repasse pendente não impede gaveta | E | G1B G6 |
| T-43 | Fechamento automático | Idem; executor não falha handoff | PG E | G1B G6 |
| T-44 | Concorrência checkout/settle/sync | Sem cobertura dupla | K PG | G2 G6 |
| T-45 | Idempotência | Replay não duplica recebível, item ou estoque | PG | G1A G2 |
| T-46 | Isolamento entre clínicas | 403/vazio; FK composta | S PG | G2 G8 |
| T-47 | Isolamento entre unidades | Filtro de unidade em caixa/relatório/repasse | S E | G8 |
| T-48 | Acesso indevido a documento | Bucket privado; URL sem auth falha | S | Fase 4 |
| T-49 | Nota externa | Número/data/anexo; sem baixa automática | E H | Fase 7 |
| T-50 | Faturamento agrupado | Vários atendimentos; conferência; depois pagamento | E H | Fase 7 |
| T-51 | Perda de entitlement Clínico | Sem operação nova; histórico e títulos permanecem | E | G8 |
| T-52 | Rollback | Flag off; particular intacto; títulos vivos | H | G8 |
| T-53 | PDF Thalita | 19 procedimentos, 7 colunas, regras associadas, sem OCR | U | Fase 4 |
| T-54 | CSV/Excel genérico | Mapeamento + prévia + confirmação | U E | Fase 4 |
| T-55 | Procedimento sem vínculo | Visível na tabela; bloqueado no atendimento | U E | Fase 3–5 |
| T-56 | Caracterização 1A (estado atual) | Documenta colapso por tipo antes da correção | U | G1A |

---

## Resultado local da Fase 1A (23/12/2026)

Branch `fix/hub-operational-service-dedupe`, base `4ab17e68`. Sem push, sem staging, sem migration.

| Suíte | Resultado |
|-------|-----------|
| `operationalServiceDedupe.characterization.test.ts` | PASS |
| `operationalServiceDedupe.integration.test.ts` | PASS |
| `hubOperationalServiceIdentity.test.ts` | PASS |
| `operationalServiceDedupe.pg.integration.test.ts` (`HUB_1A_PG_IT=1`, Postgres local `127.0.0.1:55441`) | PASS (7) |
| `encounterComandaMerge.test.ts` / `surgeryComandaMerge.test.ts` | PASS |
| Sync de comanda, appointment mirror, cancelamento, internação | PASS |
| Comissão (accrual, executor gate, P202, atribuição) | PASS |
| Estoque (`comandaStockOut`, vaccination, deworming, inventory utils, refund restock) | PASS |
| Checkout/settle unitário (types, preview, origin divergence, checkout scope, finance handoff, edit scopes) | PASS |
| `tsc --noEmit` e `npm run build` no backend | PASS |
| Lint backend | não há script de lint no backend |
| `hubSurgeryFromAppointment.integration.test.ts` | FAIL pré-existente: POST `/appointments` 403 (suíte sem mock de entitlement) |
| `hubAppointmentsBatch.integration.test.ts` | FAIL pré-existente em 2 casos: esperado 400, recebido 403 |
| `comandaSettle.pg.integration.test.ts` | não executado: aponta para staging QA compartilhado |
| Playwright / E2E | não executado nesta fatia |

Homologação manual em staging permanece pendente de autorização. Roteiro da 1A: cenários A–K, em clínica particular.

## Resultado local da Fase 1A.3 (23/12/2026)

Branch `fix/hub-operational-service-dedupe`, SHA inicial `56ddbe8d`. Sem push, sem staging, sem migration.

| Suíte | Resultado |
|-------|-----------|
| `operationalServiceDedupe.historical.test.ts` | PASS |
| `operationalServiceDedupe.characterization.test.ts` / `.integration.test.ts` | PASS |
| `hubOperationalServiceIdentity.test.ts` | PASS |
| `operationalServiceDedupe.appointmentRewrite.test.ts` | PASS |
| `operationalServiceDedupe.surgeryResync.test.ts` | PASS |
| `operationalServiceDedupe.pg.integration.test.ts` (`HUB_1A_PG_IT=1`, `127.0.0.1:55441`) | PASS |
| `operationalServiceDedupe.pg.sync.integration.test.ts` (PostgreSQL descartável) | PASS (7): replace recria IDs no RPC cru; G-04 sem hash duplica origem na corrida; hash+retry deixa 1 origem; duas origens distintas preservadas; item faturado não some; retry da mesma chave é idempotente |
| Merge, sync de comanda, mirror, cancelamento, internação (billing) | PASS |
| Comissão e estoque (mesmas suítes da 1A) | PASS |
| `hubSurgeryFromAppointment.integration.test.ts` | PASS após fixture de entitlement beta e datas futuras (o 403/409 era setup de teste) |
| `hubAppointmentsBatch.integration.test.ts` | PASS após fixture de entitlement beta |
| `tsc --noEmit` e `npm run build` | PASS |
| `comandaSettle.pg.integration.test.ts` | não executado: aponta para staging QA compartilhado |
| Playwright / E2E | não executado nesta fatia |

### Roteiro de homologação em staging (quando autorizado)

1. Clínica particular: dois curativos no mesmo atendimento geram duas cobranças; re-sync não cria terceira.
2. Consulta que adota a linha da agenda continua uma cobrança só.
3. Editar horário, pet ou preço sem mudar a lista de serviços: IDs da agenda e adoção clínica permanecem.
4. Incluir ou remover serviço depois da adoção: conferir se a comanda não duplica; revisão humana se o vínculo clínico zerar.
5. Comanda histórica com duas linhas do mesmo tipo e uma linha clínica sem vínculo: sync não aumenta o total.
6. Comanda parcialmente faturada: item faturado permanece; item manual permanece.
7. Duas syncs simultâneas da mesma origem: uma representação ativa.
8. Sync simultânea com faturamento: sem item perdido e sem cobertura inconsistente.
9. Ficha cirúrgica já criada: re-sync só atualiza cabeçalho; linha clínica editada não é sobrescrita.
10. Segunda clínica: isolamento; nenhum dado da clínica A na B.

## Fase 1A.4 — homologação em staging (23/12/2026)

**Interrompida antes do push/deploy.** H01–H16: BLOCKED.

| Check | Resultado |
|-------|-----------|
| `origin/staging` | `efa3bdab` |
| API staging `/health/version` | `ea510025` (`origin/main`), health live OK |
| Hub staging | 302 SSO Vercel; SHA do frontend não confirmado |
| G-04 no banco staging | presente; grants `postgres` + `service_role` |
| Push / deploy / H01–H16 | não executados |

---

## Homologação manual mínima (piloto)

1. Clínica particular: consulta, caixa, pública, Recebe.
2. Clínica piloto: importar PDF, vincular Consulta Domiciliar, atender misto, receber coparticipação, ver repasse pendente, registrar NF externa, baixar depois.
3. Segunda unidade: convênio da clínica, filtro de unidade no financeiro.
4. Tentativa de abrir anexo de outra clínica.

## Segurança

Isolamento, RLS das tabelas novas, grants, upload, URL assinada, permissão de baixa/estorno/ajuste. Sem avançar fiscal.
