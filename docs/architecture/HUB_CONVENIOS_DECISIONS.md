# Decisões — Gestão de convênios veterinários

Fonte de verdade das decisões de produto. Arquitetura: [HUB_CONVENIOS_ARCHITECTURE.md](./HUB_CONVENIOS_ARCHITECTURE.md). Evidências: [HUB_CONVENIOS_AUDIT_EVIDENCE.md](./HUB_CONVENIOS_AUDIT_EVIDENCE.md).

**Status geral:** D01–D08 aprovadas em 23/12/2026. Não reabrir sem incompatibilidade técnica concreta, evidência e alternativa.

Legenda: [HUB_CONVENIOS.md](./HUB_CONVENIOS.md).

---

## D01 — Catálogo operacional unificado e vínculo obrigatório

**[Produto]** Aprovado.

O catálogo `hub_service_types` permanece unificado. Existem três identidades distintas:

1. Serviço operacional do Hub.
2. Procedimento comercial da operadora.
3. Responsabilidade financeira.

Um procedimento pode existir na tabela importada sem vínculo, mas **não** pode ser usado em atendimento até vincular-se a um serviço do Hub.

Na importação, o usuário escolhe:

1. Vincular a um serviço existente.
2. Criar novo serviço.
3. Configurar posteriormente.

Criação individual ou em lote é permitida. Não obrigar configurar a tabela inteira antes de usar o que já estiver vinculado. Não criar serviços nem confirmar equivalências sem autorização humana.

Vários procedimentos da mesma operadora podem apontar para o mesmo serviço. Cada procedimento preserva identidade, regras e valores.

**Justificativa:** **[Schema]** `hub_service_type_id` é obrigatório em agenda, consulta, cirurgia e medicação. Comissão, recursos e sincronização operacional dependem do serviço.

**Descartado:** usar o procedimento diretamente sem vínculo operacional.

---

## D02 — Disponibilidade reversível por modalidade

**[Produto]** Aprovado.

Não criar tipo imutável de serviço particular ou exclusivo de convênio. Um serviço pode ser:

- só particular;
- só de um ou mais convênios;
- particular e convênios ao mesmo tempo.

A disponibilidade é configurável e reversível. Desativar o particular **não** apaga o preço já configurado.

Distinguir:

- particular desabilitado;
- particular habilitado sem preço configurado;
- particular gratuito;
- particular com preço fixo;
- particular com preço variável;
- particular com matriz de preços.

**[Produto]** `sale_amount = 0` **não** indica indisponibilidade.

**[Schema]** Achados a respeitar: `sale_amount` é `NOT NULL DEFAULT 0`; create exige número ≥ 0; update torna o campo opcional; com matriz, `sale_amount` recebe o menor preço dos tiers; `price_mode` é `fixed` \| `variable`; a matriz vive em JSONB.

**[Código]** `z.coerce.number()` pode converter vazio ou nulo em zero.

**Não aprovado:** alterar a nullability de `sale_amount`. A persistência física ainda é decisão técnica aberta (T01).

Serviços existentes preservam o comportamento particular atual.

---

## D03 — Deduplicação por identidade da execução

**[Produto]** Aprovado como entrega independente da funcionalidade de convênios.

Distinguir repetição legítima de um serviço e repetição da sincronização da mesma execução. O tipo de serviço não basta para declarar duplicidade.

Pontos atuais a caracterizar antes de qualquer correção:

- `findAppointmentServiceDedupe`
- merge de serviços na comanda
- espelho agenda → ficha cirúrgica em `hubSurgeryFromAppointment.ts`

Dois curativos distintos no mesmo serviço operacional devem ser preservados. Sincronizar de novo a mesma execução não pode criar outra cobrança.

Preservar os mecanismos que já evitam cobrança duplicada entre agenda, atendimento, cirurgia e comanda.

Antes de implementar: testes que reproduzam o problema e caracterizem o comportamento atual. Sem correção retroativa de histórico sem análise e aprovação específicas.

---

## D04 — Executor independente do faturamento

**[Produto]** Aprovado como entrega independente.

Ausência de executor não bloqueia faturamento, recebível, pagamento, cobrança, encerramento operacional, encaminhamento ao Financeiro nem fechamento manual ou automático do caixa.

Com regra de comissão aplicável e executor ainda ausente, a comissão fica pendente de atribuição. A regularização posterior preserva snapshots e não duplica comissão.

Clientes sem comissão não ganham etapa obrigatória nova.

Para convênios, a divisão entre pagadores não duplica a apuração. A base percentual considera o valor comercial líquido devido à clínica, não o preço particular de referência.

A política detalhada de recusa, perda, ajuste e estorno deve ser documentada antes da implementação de comissão em convênio (T08). Não criar ciclo de pagamento de comissões nesta frente.

**[Código]** Hoje `leave_pending` e a geração direta de cobrança podem bloquear com `COMMISSION_EXECUTOR_REQUIRED`. `receive_now` já fatura sem executor. Existe `backfillServiceExecutorCommissionStaff`. Há apuração e relatório, não pagamento ao profissional.

---

## D05 — Fundação genérica de responsabilidade financeira

**[Produto]** Aprovado.

Arquitetura genérica de responsáveis, inicialmente só **tutor** e **operadora de convênio**. Não implementar outros tipos nesta frente. Evitar restrições que impeçam extensão futura.

Um procedimento realizado gera **um** item operacional de comanda, com uma ou mais parcelas de responsabilidade. A soma das parcelas corresponde ao valor comercial devido à clínica.

Não duplicar procedimento, item, comissão ou estoque.

**Descartado:** desconto como cobertura; pacote como responsabilidade da operadora; recebível complementar sem vínculo para simular rateio; tutor fictício; financeiro paralelo.

**[Schema]** A comanda já tem vários recebíveis, hoje todos do tutor. `uniq_hub_receivable_lines_comanda_item_cover` impede duas coberturas ativas do mesmo item. Complementar usa `comanda_item_id` nulo — isso não rateia o item.

**[Produto]** Não remover a constraint atual sem proteção equivalente ou superior. A nova modelagem garante unicidade por parcela, isolamento multi-tenant e consistência transacional, no padrão tenant-aware da migration 194.

Atendimento particular existente continua como responsabilidade integral do tutor.

Detalhe dos invariantes: [HUB_CONVENIOS_FINANCIAL_INVARIANTS.md](./HUB_CONVENIOS_FINANCIAL_INVARIANTS.md).

---

## D06 — Modelo comercial híbrido

**[Produto]** Aprovado. Opção C: gestão **manual** de convênios inclusa no módulo Clínico.

Inclui: operadoras, planos, vínculo com o pet, tabelas, importação PDF/Excel/CSV, vínculo com serviços, coparticipação manual, previsão de repasse, recebíveis da operadora, conciliação manual, faturamento e nota externa.

Não criar add-on para o escopo manual. Integrações automáticas futuras (elegibilidade, coparticipação, autorização, sincronização de tabela, conciliação) ficam fora do escopo atual. Não definir preços futuros. Não alterar billing, planos ou entitlements nesta fase.

Acesso respeita o módulo Clínico e as permissões financeiras existentes. Downgrade, cancelamento ou perda de entitlement: ver T09. Histórico e obrigações já constituídas permanecem consultáveis e liquidáveis.

---

## D07 — Nota fiscal externa no MVP

**[Produto]** Aprovado.

A gestão de convênios funciona independentemente da homologação fiscal integrada. O usuário agrupa recebíveis da operadora, confere, registra valores aprovados, prepara faturamento individual ou agrupado, registra nota emitida fora do Hub (número, data, PDF/XML, envio) e acompanha o recebimento.

Emissão ou registro da nota **não** é recebimento e **não** dá baixa automática. Pagamento usa o ledger existente.

Preparar integração fiscal futura sem avançar gates. Não assumir que o responsável financeiro é o tomador, nem que o valor do repasse é a base tributável em todos os cenários.

**[Código]** O tomador fiscal já aceita CPF/CNPJ. A auditoria não identificou fluxo operacional completo de registro de nota externa da operadora.

---

## D08 — Armazenamento privado

**[Produto]** Aprovado.

Tabelas, PDFs, planilhas, demonstrativos, notas, XMLs e documentos de faturamento de convênio usam armazenamento **privado**. Não reutilizar buckets públicos.

Garantir isolamento por clínica, escopo de unidade quando aplicável, permissões, referências entre tenants, URL temporária ou acesso autenticado, validação de tipo/tamanho, processamento seguro, auditoria, retenção/exclusão e proteção de dados comerciais e pessoais.

**[Código]** Buckets clínicos públicos atuais são risco separado. Não alterá-los nesta frente sem aprovação específica.

---

## Alternativas descartadas (consolidado)

| Alternativa | Motivo |
|-------------|--------|
| Procedimento sem serviço no atendimento | D01; schema clínico exige serviço |
| Tipo permanente “serviço de convênio” | D02 |
| `sale_amount = 0` como indisponível | D02; zero já é gratuito/cortesia |
| Deduplicar só por `hub_service_type_id` | D03 |
| Bloquear faturamento sem executor | D04 |
| Dois itens de comanda para dois pagadores | D05; duplica operação |
| Desconto / pacote / complementar órfão / tutor fictício | D05 |
| Remover o índice 182 sem substituto | D05 |
| Add-on para gestão manual | D06 |
| Depender da emissão fiscal integrada | D07 |
| Reusar bucket clínico público | D08 |

---

## Decisões técnicas ainda abertas

Não são decisões de produto. Precisam de proposta e aprovação antes da fase correspondente.

| ID | Tema | Bloqueia |
|----|------|----------|
| T01 | Persistência da disponibilidade particular e do preço “não configurado”, sem assumir `sale_amount` anulável | Fase 3 |
| T02 | Nomes físicos das tabelas de convênio, parcelas e responsáveis | Fase 2–3 |
| T03 | Resolvida na Fase 1A: identidade pela linha de origem; adoção por `hub_appointment_service_id`; pareamento histórico só 1:1 não ambíguo | Fase 1A |
| T04 | Fórmulas canônicas e evolução compatível dos campos atuais `paid_total` / `balance_due` | Fase 1C e 2 |
| T05 | Mapa Petlove P/M/G/GG ↔ portes do Hub | Fase 4–5 |
| T06 | Escopo unidade: o que herda da clínica e o que pode ter override | Fase 3 |
| T07 | Permissões novas vs reuso de `hub.service_types.*` e `hub.financial.*` | Fase 3 e 7 |
| T08 | Comissão em recusa, perda, ajuste e estorno da operadora | Fase 6 |
| T09 | Comportamento exato em downgrade/perda do módulo Clínico | Fase 3 e 8 |
| T10 | Nome e mecanismo da feature flag de exposição, sem esconder obrigação já faturada | Fase 2 e 8 |
| T11 | Unicidade física substituta do índice 182 (parcela + tenant) | Fase 2 |
| T12 | Política de retenção dos arquivos privados | Fase 4 e 7 |

---

## Informações externas pendentes

Não converter em regra comercial confirmada.

| ID | Pendência | Bloqueia documentação? | Bloqueia fase |
|----|-----------|------------------------|---------------|
| E01 | Tabela Petlove: valor total ou repasse líquido | Não | Fase 5–6, se a regra A/B não for configurável na clínica. Com regra configurável, deixa de ser bloqueio arquitetural |
| E02 | Como a operadora determina o valor aprovado | Não | Fase 7 (conciliação), não a fundação |
| E03 | NF individual ou agrupada por competência | Não | Fase 7; o MVP deve permitir os dois |
| E04 | Previsão de repasse depende do envio da NF? | Não | Fase 5–7; `due_date` pode ficar nulo |
| E05 | Formatos de outras operadoras | Não | Fase 4 para adapters extras; CSV/Excel cobrem o genérico |
| E06 | Regras fiscais/contábeis tutor vs operadora | Não para NF externa manual | Emissão fiscal integrada futura |

Correções 1A, 1B e 1C **não** dependem de E01–E06.

---

## Registro de alterações

| Data | Alteração |
|------|-----------|
| 23/12/2026 | D01–D08 registradas como aprovadas. Fase 0 documental aberta. |
| 23/12/2026 | Fase 0 encerrada e aprovada. T01–T12 e E01–E06 permanecem abertas. Fase 1A autorizada só para implementação local da deduplicação. |
| 23/12/2026 | T03 resolvida na implementação local da Fase 1A. T01–T02, T04–T12 e E01–E06 permanecem abertas. Fases 1B, 1C e 2 não iniciadas. |
| 23/12/2026 | Fase 1A.3: ambiguidade histórica não empilha cobrança; IDs da agenda preservados quando a forma da lista não muda; sync da comanda usa hash de estado. Unique de origem não criado. Homologação em staging continua sem autorização. |
| 23/12/2026 | Fase 1A.4 autorizada, mas interrompida antes do push/deploy: API staging serve `ea510025` (`main`); `origin/staging` = `efa3bdab`. Produção continua bloqueada. |
