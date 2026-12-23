# Roadmap — Gestão de convênios veterinários

Fonte de verdade de fases, gates e branches. Testes: [HUB_CONVENIOS_TEST_MATRIX.md](./HUB_CONVENIOS_TEST_MATRIX.md).

**Produção permanece bloqueada.** A Fase 0 foi encerrada e aprovada. A Fase 1A/1A.3 está local em `fix/hub-operational-service-dedupe`. A Fase 1A.4 autorizou homologação em staging, mas a integração foi interrompida antes do push/deploy: a API publicada serve `ea510025` (`origin/main`) e `origin/staging` está em `efa3bdab`.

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

Independente. Gate próprio. Implementação local concluída em `fix/hub-operational-service-dedupe`. A Fase 1A.3 estabilizou os riscos da deduplicação. Gate G1A: GO técnico local após 1A.3. Homologação em staging depende de autorização explícita.

Entregáveis locais: testes de caracterização; identidade canônica T03; correção dos três pontos; regressão particular.

Critérios de aceite: seção “Fase 1A — resultado local” abaixo.

Rollback: reverter o commit da correção; testes de caracterização permanecem; nenhuma migration foi criada.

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

## Fase 1A — resultado local

### Objetivo

Corrigir a deduplicação para identidade da execução, preservando a proteção contra cobrança duplicada entre agenda, clínica e comanda.

### Identidade canônica (T03)

Ver [HUB_CONVENIOS_ARCHITECTURE.md](./HUB_CONVENIOS_ARCHITECTURE.md) §5. Não foi criada entidade global nova.

### Comportamento anterior **[Código, caracterização]**

- `findAppointmentServiceDedupe` buscava a **primeira** linha da agenda daquele tipo (`limit 1`).
- Unique de adoção impedia duas adoções da mesma linha; a segunda execução do mesmo tipo tentava readotar a primeira.
- Merge da comanda removia espelho da agenda por `origin_id` **ou** `hub_service_type_id` e pulava a segunda linha clínica do mesmo tipo.
- `loadSurgeryLines` usava `seen` por tipo; a segunda linha cirúrgica sumia.
- Sync já evitava re-lançar origem faturada. Não havia unique em `(comanda_id, origin_type, origin_id)`.

Evidência pré-correção (testes do comportamento desejado, SHA de base `4ab17e68`): merge B/C/D/E/H/J falhavam; A/F/G/H2 e a proteção consulta+hemograma passavam. Integração: A passava; D falhava (segundo curativo reutilizava o mesmo `hub_appointment_service_id`); B/C falhavam (sync mantinha 1 de 2); E falhava (espelho mantinha 1 de 2).

### Correção implementada

- adoção da próxima linha da agenda ainda livre daquele tipo
- merge por IDs de origem/adoção, sem skip por tipo
- espelho cirúrgico preserva cada linha e o `hub_appointment_service_id`
- retry após unique: próxima linha livre; se não houver, execução sem adoção
- unique de origem na comanda **não** introduzido
- sem UPDATE/DELETE histórico e sem backfill financeiro

### Critérios de aceite da Fase 1A

- Dois curativos no mesmo serviço geram duas linhas clínicas e dois itens de comanda — atendido nos testes locais
- Sincronizar de novo não cria terceiro item nem segunda cobrança — atendido
- Agenda com um serviço e consulta que adota essa linha continua gerando uma cobrança só — atendido
- Cirurgia espelhada da agenda não perde a segunda linha do mesmo tipo — atendido no teste E da 1A
- Unique de adoção da linha da agenda permanece — atendido, inclusive em PostgreSQL local
- Testes de caracterização passam a exigir o comportamento correto — atendido
- Regressão particular unitária/integração mock verde nos fluxos alterados; E2E filtrado e staging **não** executados nesta etapa
- Nenhum dado histórico reescrito
- Sem mudança de convênio, saldo ou fiscal

### Fora da 1A

Parcelas, convênio, comissão (política), fórmulas 1C, importação, UI nova, correção do executor (1B).

### Rollback local

Reverter o commit da Fase 1A. Não há migration para desfazer. Homologação e produção não foram alteradas.

### Riscos residuais

Registro original da 1A, preservado. A 1A.3 reclassificou estes itens na seção seguinte.

- `hub_replace_appointment_services` apaga e reinsere linhas da agenda; os IDs não sobrevivem a essa troca.
- Re-sync de ficha cirúrgica já existente atualiza só o cabeçalho; não reespelha linhas novas da agenda.
- Pareamento histórico ambíguo não associa; uma sync posterior pode manter espelho da agenda e linha clínica sem vínculo.
- Duplo lançamento sequencial do mesmo tipo, depois de esgotar as linhas da agenda, vira execução extra — o mesmo critério do cenário D.
- Internação ainda remove espelho da agenda por tipo/grupo; fora do escopo da 1A.
- Sem unique de origem na comanda; a idempotência depende do rebuild e do RPC G-04.

## Fase 1A.3 — resultado local

### Objetivo

Fechar os riscos residuais da deduplicação antes de qualquer homologação em staging.

### Correções

- grupo histórico ambíguo não empilha cobrança; a linha clínica sem vínculo fica no atendimento e sai da comanda até revisão
- linha clínica já faturada sem vínculo impede novo espelho da agenda do mesmo tipo/pet
- patch da agenda preserva IDs quando quantidade e tipo por ordem não mudam
- sync da comanda envia hash de estado e retenta em `BALANCE_CHANGED`

### Rollback local

Reverter o commit da 1A.3 e, se necessário, o da 1A (`56ddbe8d`). Não há migration. Homologação e produção não foram alteradas.

### Riscos residuais após 1A.3

- Inclusão, remoção ou troca de tipo na agenda ainda chama replace e recria IDs; a adoção clínica zera (`ON DELETE SET NULL`). Sem IDs no payload do patch, preservar identidade nesses casos exigiria mudança de contrato.
- Linha clínica histórica sem vínculo em grupo ambíguo não entra na comanda até revisão humana — evita cobrança extra; pode deixar de faturar um extra clínico ainda não confirmado.
- Linha clínica faturada sem vínculo segura o espelho da agenda daquele tipo/pet — evita segunda cobrança; um segundo serviço legítimo do mesmo tipo pode ficar para revisão.
- RPC G-04 sem hash ainda pode repetir origem; o caminho da aplicação usa hash. Fallback legado sem RPC continua sem lock.
- Unique de origem na comanda não foi criado: há evidência de corrida no RPC cru, mas o protocolo com hash bastou nos testes locais; duplicatas históricas em staging/produção não foram consultadas.
- Re-sync de ficha cirúrgica existente continua só no cabeçalho, de propósito, para não sobrescrever o prontuário. Agenda, ficha e comanda podem divergir depois de inclusão/remoção posterior na agenda.
- Internação ainda deduplica por tipo/grupo; fora da 1A, sem evidência de regressão desta fatia.
- Duplo lançamento sequencial depois de esgotar as linhas da agenda continua execução extra.

## Fase 1A.4 — homologação interrompida

A integração em staging **não** foi feita. Evidência de 23/12/2026:

- `origin/staging` = `efa3bdab`
- `origin/main` = `ea510025`
- API staging (`/health/version`) = `ea510025`, `deployment_env=staging`
- `main` e `staging` divergiram (merge-base `a6363752`)
- Git staging contém Recebe/Mercado Pago; a API publicada contém o relatório de vendas e o autosave/impressão de `main`
- Hub `hub-staging.petmi.app` responde 302 para SSO da Vercel; SHA do frontend não pôde ser lido sem bypass

Publicar a fatia 1A sobre `origin/staging` e fazer deploy desse SHA substituiria o build hoje em execução e misturaria fluxos financeiros de Recebe com a base atualmente homologável. A 1A.4 pede interrupção nesse caso.

G-04 no banco de staging: funções presentes; `EXECUTE` só para `postgres` e `service_role`. Fallback da sync só dispara se o RPC estiver ausente no cache/schema. A homologação H01–H16 não começou.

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
