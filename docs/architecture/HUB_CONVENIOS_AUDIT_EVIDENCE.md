# Evidências históricas — auditorias de convênios

Este arquivo preserva o que as auditorias inicial (22/12/2026) e complementar (23/12/2026) **confirmaram**. Não é especificação. A fonte normativa passou a ser [HUB_CONVENIOS_DECISIONS.md](./HUB_CONVENIOS_DECISIONS.md) e os documentos irmãos. A Fase 0 foi aprovada em 23/12/2026; este relatório permanece evidência histórica.

Repositório auditado: `PetiMiUniverse-g03`, branch `staging`, SHA de referência da Fase 0: `efa3bdab`.

O PDF de referência é `Dra. Thalita Souza.pdf`, impressão do ERP Saúde Petlove em 21/12/2026. Na Fase 0 o arquivo estava em `~/Downloads/`, fora do repositório.

---

## Catálogo e operação

- **[Schema]** `hub_service_types` é por `clinic_id`, sem `unit_id`. `sale_amount` `NOT NULL DEFAULT 0`.
- **[Schema]** `hub_service_type_id` `NOT NULL` em `hub_appointment_services`, `hub_encounter_services`, `hub_surgery_services`, `hub_encounter_medication_administrations`.
- **[Schema]** Comanda, orçamento, internação e linha de recebível aceitam serviço nulo.
- **[Código]** Create de serviço exige `sale_amount` numérico ≥ 0. Bootstrap grava `0`.
- **[Código]** `resolveAppliedSaleAmount(0, catálogo)` mantém zero como cortesia/cobertura.
- **[Código]** Deduplicação por tipo em `findAppointmentServiceDedupe`, `applyEncounterServiceLinesToComandaItems`, `applySurgeryServiceLinesToComandaItems` e `loadSurgeryLines` em `hubSurgeryFromAppointment.ts`.
- **[Schema]** Unique parcial: um `hub_appointment_service_id` só pode ser adotado uma vez na consulta e na cirurgia.
- **[Schema]** Não há unique em `hub_comanda_items (comanda_id, origin_type, origin_id)`. A sync já filtra origem faturada por `origin_type:origin_id`.

## Financeiro

- **[Schema]** Comanda → recebíveis 1:N. Recebível atual aponta para `guardian_id`.
- **[Schema]** `uniq_hub_receivable_lines_comanda_item_cover` em `(comanda_item_id) WHERE covers_comanda_item`.
- **[Schema]** Complementar nasce com `comanda_item_id` nulo.
- **[Código]** Checkout agrupa `all` / `by_pet` / `manual` e copia `guardian_id` da comanda.
- **[Código]** Comanda pública expõe totais comerciais e valores por item.
- **[Código]** Recebe fatura itens abertos e cobra residual dos recebíveis.
- **[Código]** Lista e detalhe da comanda não calculam `paid_total` da mesma forma. Bundle do tutor usa `final − posted` sem refund de linha.
- **[Código]** `due_date` e `competence_date` são anuláveis. Aging já tem bucket sem vencimento.

## Comissão, estoque, caixa, fiscal, arquivos

- **[Código]** Comissão apura no faturamento, por linha de recebível. Sem ciclo de pagamento ao profissional.
- **[Código]** `leave_pending` e cobrança direta podem bloquear sem executor. `receive_now` não bloqueia. Há backfill posterior.
- **[Código]** Estoque: `encounter_out` na execução clínica; `sale_out` no checkout; unique por referência.
- **[Código]** Fechar a gaveta não exige saldo zero do tutor. Handoff `leave_pending` pode falhar e o caixa fecha mesmo assim.
- **[Código]** Gates fiscais fechados. Tomador aceita CPF/CNPJ. Sem fluxo operacional completo de NF externa da operadora.
- **[Código]** Não há importador CSV/Excel/PDF de tabela. Não há leitor de PDF/planilha no backend além de `pdfkit` para gerar PDF.
- **[Código]** Vários buckets clínicos são públicos. `hub-clinical-files` é criado com `public: true` e o upload devolve `getPublicUrl`. Fotos (`hub-pet-photos`, `hub-staff-photos`, `hub-boarding-media`) também nascem públicas. Risco separado de D08; esta frente não altera esses buckets.

## PDF Petlove (Thalita)

- Texto extraível, 9 páginas, 19 procedimentos, sem código externo.
- Colunas: Cão P/M/G/GG e Gato P/M/G.
- Consulta Domiciliar, Vet da Família e Protocolo Vacinal: R$ 92 cada, regras distintas.
- Página 1 = valores; páginas 2–8 = regras; página 9 sem conteúdo útil.
- URL de impressão: grupos de repasse, id `1699696`.
- OCR e IA não são necessários para este arquivo.
- **[Pendente]** se R$ 92 inclui coparticipação.

## Conclusão das auditorias (histórica)

A gestão manual cabe na arquitetura atual se serviço, procedimento e responsabilidade financeira permanecerem distintos; se o particular não usar zero como indisponibilidade; e se a cobertura financeira passar a ser por parcela, sem abandonar a proteção contra cobrança duplicada.

## Caracterização da Fase 1A (23/12/2026)

Este bloco não substitui as auditorias acima. Registra a evidência local antes e depois da correção.

**Antes da correção**, no código de `4ab17e68`:

- adoção pegava só a primeira linha da agenda daquele tipo
- merge da comanda colapsava a segunda execução do mesmo tipo
- espelho cirúrgico descartava a segunda linha do mesmo tipo
- testes do comportamento desejado falharam em B/C/D/E/H/J no merge e em D/B/C/E na integração; A e as proteções de adoção explícita / consulta+hemograma já passavam

**Depois da correção**, a identidade passou a ser a linha de origem. Unique de adoção preservado. Sem migration. Sem backfill. Detalhe em [HUB_CONVENIOS_ARCHITECTURE.md](./HUB_CONVENIOS_ARCHITECTURE.md) §5 e [HUB_CONVENIOS_TEST_MATRIX.md](./HUB_CONVENIOS_TEST_MATRIX.md).

## Caracterização da Fase 1A.3 (23/12/2026)

Este bloco preserva a evidência da 1A e registra o fechamento dos riscos residuais. Base: `56ddbe8d`. Sem push, staging ou migration em banco compartilhado.

**Antes da 1A.3**, no código de `56ddbe8d`:

- merge ambíguo mantinha espelho da agenda **e** inseria a linha clínica sem vínculo (2 agendas + 1 clínica = 150; 2+2 = 200)
- `hub_replace_appointment_services` recriava IDs mesmo com o mesmo serviço; FKs de adoção `ON DELETE SET NULL`
- três chamadas concorrentes a `hub_apply_comanda_items_change` sem hash, com o mesmo `delete_id` obsoleto, gravaram 3 itens da mesma origem

**Depois da 1A.3:** merge ambíguo não aumenta o total; linha clínica faturada sem vínculo não ganha espelho novo; IDs da agenda sobrevivem quando a forma da lista não muda; protocolo de hash+retry deixa uma origem ativa. Unique de origem na comanda não foi introduzido.
