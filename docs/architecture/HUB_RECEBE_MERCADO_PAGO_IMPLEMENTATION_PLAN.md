# Plano de implementação — Mercado Pago no PetMi Recebe

**Status:** A1 aprovada no SHA `0107c7656d8857cce14b438ae9e1184dc1a479dd`. A2 e A2.1 aprovadas e registradas no SHA `ffb51644cc953ec885b712323a438b5d02a172e1`. A3 e A3.1 no SHA `cde7fc0cec7c6715cc9605050b7e91c9a4c50251`. H1 e H1.1 atualizam as pré-checagens de staging. H2 publicou o SHA `a9cf70f5febf76e001cf67214c6f90c1c4e83b10` em staging. A H3 foi aprovada e encerrada formalmente no commit `2b05ef043c04f06e8c127c664114a70cebd25957`. A A4 foi aprovada oficialmente e registrada no SHA `f946447449c8e2c97b7e8e3ee0246bf19fc3ee50`. A A5 foi aprovada conceitualmente e ainda não está encerrada. A6 a A9 continuam sem autorização. O Mercado Pago não está homologado para pagamentos reais.  
**Data:** 23/12/2026.  
**Branch:** `feat/hub-recebe-mercadopago`.  
**Discovery:** [HUB_RECEBE_MERCADO_PAGO_DISCOVERY.md](./HUB_RECEBE_MERCADO_PAGO_DISCOVERY.md).  
**Laboratório:** [experiments/mercadopago-recebe-poc](../../experiments/mercadopago-recebe-poc/README.md).  
**ADR InfinitePay:** [ADR_HUB_RECEBE_INFINITEPAY.md](./ADR_HUB_RECEBE_INFINITEPAY.md).  
**Loop de fatias:** [HUB_DEV_LOOP.md](./HUB_DEV_LOOP.md).

A etapa de experimentação financeira do laboratório fica pausada. O bloqueio do checkout, agora registrado como `service_error`, permanece pendência de homologação externa. Esse bloqueio não impede o desenvolvimento das demais partes da integração. Nenhuma Order ou Preference nova será criada nesta etapa. Nenhuma evidência do laboratório será apagada.

## Decisões travadas

| Decisão | Definição |
|---|---|
| Aplicação | PetMi permanece a aplicação central de integração. |
| Conexão | Cada estabelecimento conecta a própria conta Mercado Pago por OAuth. |
| Destino do dinheiro | Recebimento direto na conta do estabelecimento. |
| Comissão | O PetMi não cobra comissão. `marketplace_fee` não é enviado. |
| Aplicação por clínica | A clínica não cria aplicação própria no Mercado Pago Developers. |
| Coexistência | Mercado Pago e InfinitePay convivem no mesmo add-on PetMi Recebe. InfiniteTap permanece no provedor InfinitePay. |
| Checkout | Checkout Pro — Orders é a implementação prioritária, encapsulada em um adapter. |
| Preferences | Somente evidência diagnóstica. Não entra na arquitetura definitiva. |
| Point e aproximação Mercado Pago | Fora desta etapa. |
| Billing SaaS | A integração de assinaturas do Mercado Pago não é alterada. |
| Credenciais reais | Não são usadas nesta etapa. |
| Piloto com conta real | Planejado e não autorizado. |

## Estado da arquitetura atual

O Recebe já separa três eixos: intent da cobrança, transação confirmada do provedor e alocação por `hub_allocate_provider_transaction` até `hub_post_payment`. O add-on, o grant, o RBAC `hub.recebe.*` e a flag `HUB_RECEBE_ENABLED` são independentes do provedor.

O banco já tem coluna `provider` e unicidade de configuração por clínica e por unidade. Os `CHECK` ainda aceitam somente `infinitepay`. O código cria intent, webhook, confirmação e textos de interface como se houvesse um único provedor.

```text
Hoje
  Cobrar — Comanda
    → intent InfinitePay (checkout_link | infinite_tap)
    → webhook /api/public/recebe/infinitepay/webhook
    → inbox → payment_check
    → transação → allocate → hub_post_payment

Assinatura SaaS, sem mudança
  MERCADOPAGO_ACCESS_TOKEN
    → /api/public/mercadopago/webhook
    → hub_platform_billing_webhook_inbox
```

### Componentes reutilizáveis

- Add-on `recebe`, grants, permissões e kill switch.
- Pipeline intent → transação → alocação → ledger.
- `uniq_hub_payment_intents_open_source`: um intent aberto por origem, já sem distinguir provedor.
- Snapshot `hub_payment_intent_allocations`.
- Inbox durável, retry, lease e reprocessamento.
- Pendências `hub_payment_exceptions`.
- Cofre AES-256-GCM com AAD por clínica, provedor, versão e finalidade.
- Unicidade de configuração `(clinic_id, provider)` e `(clinic_id, unit_id, provider)`.
- Drawer **Cobrar — Comanda**, página pública e preparação de recebíveis.
- HMAC do webhook Mercado Pago já usado no billing, como padrão, sem reutilizar o segredo do billing.
- Bloqueios das migrations 225 e 226, depois de generalizados.
- Testes atuais de InfinitePay, InfiniteTap e drawer unificado, como rede de regressão.

### Acoplamentos que a generalização precisa remover

1. `CHECK (provider IN ('infinitepay'))` em configuração, intents, transações e inbox.
2. Segredo com `purpose = api_key` e prefixo `inchk_`.
3. Contrato `TutorPaymentProvider` preso a `handle`, `apiKey` e `slug`.
4. Factory `getTutorPaymentProvider` aceitando só InfinitePay.
5. Status do add-on lendo só a configuração InfinitePay da clínica.
6. Confirmação exigindo `order_nsu`, `transaction_nsu` e `slug`.
7. Busca de intent e de estorno por NSU sem filtrar provedor e clínica.
8. Nota do ledger “Petmi Recebe / InfinitePay”.
9. Método vazio caindo em Pix.
10. Bloqueio entre comanda e lote somente quando o InfiniteTap participa.
11. Página pública escolhendo o intent aberto mais recente sem filtrar canal nem provedor.
12. Textos de interface com o nome InfinitePay em fluxos que passarão a ser multiprovedor.
13. Busca de intent por `order_nsu` sem filtrar clínica. `order_nsu` permanece o identificador interno do Hub, único por clínica. O id da Order do Mercado Pago entra em coluna própria.
14. Inbox enfileira e confirma com `provider` padrão `infinitepay`.

## Arquitetura proposta

```text
PetMi Recebe
  Configuração por clínica, com unidade opcional:
    InfinitePay: handle + API Key
    Mercado Pago: OAuth + PKCE, tokens cifrados, user_id
  Provedor preferencial da clínica

  Cobrar — Comanda / lote
    → escolhe o provedor
    → intent com provider e versão da conexão
    → adapter InfinitePay ou adapter Mercado Pago Orders
    → link do Checkout Pro

  Webhooks separados
    /api/public/recebe/infinitepay/webhook
    /api/public/recebe/mercadopago/webhook
    → inbox do Recebe
    → consulta autenticada no provedor daquele intent
    → transação → allocate → hub_post_payment
```

OAuth, callback e renovação usam variáveis próprias `HUB_RECEBE_MP_*`. Não há fallback para `MERCADOPAGO_ACCESS_TOKEN` nem para `MERCADOPAGO_WEBHOOK_SECRET`.

## Classificação das capacidades

| Capacidade | Classe | Base |
|---|---|---|
| Aplicação PetMi Recebe distinta do billing | Comprovada no laboratório | Application ID `2248348805013639` |
| OAuth centralizado com PKCE da conta de teste `3818300685` | Comprovada no laboratório | Autorização, identidade, renovação |
| Recusa de Orders com credencial TEST | Comprovada no laboratório | HTTP 401 `invalid_credentials` |
| Criação de Order com OAuth `APP_USR` da conta de teste | Comprovada no laboratório | HTTP 201, `user_id` e `application_id` conferidos |
| Preference diagnóstica com a mesma credencial OAuth | Comprovada no laboratório | HTTP 201, `collector_id=3818300685`, `marketplace_fee=0` |
| Checkout Pro de Orders e de Preferences concluir pagamento de teste | Dependente de homologação externa | Checkout terminou sem transação; pendência `service_error` |
| Pix, cartão, convidado, webhook de pagamento, taxas, líquido e liberação | Dependente de homologação externa | Nenhum pagamento de teste foi confirmado |
| Pipeline Recebe, ledger, drawer e InfinitePay/InfiniteTap | Existente no Hub | Código e testes atuais |
| Adapter Mercado Pago, OAuth no Hub, webhook do Recebe, flags de rollout | A implementar e testar localmente com mocks e fixtures | Ainda não existe no Hub |
| Piloto com conta real de estabelecimento autorizado | Não autorizado | Etapa futura, cobrança de baixo valor, sem comissão |

Mocks e fixtures validam criação, idempotência, webhook assinado, consulta, alocação, duplicidade, renovação e revogação. Eles não homologam o checkout externo.

## Fases

Cada fase de produto fecha com testes do módulo. Smoke E2E filtrado, deploy de SHA e regressão completa ficam em chats próprios. Esta proposta não executa migration nem deploy.

| Fase | Entrega | Depende de | Gate |
|---|---|---|---|
| A0 | Aprovação deste plano | Discovery e laboratório preservados | Aprovação registrada. Sem código de produto. |
| A1 | Base multiprovedor, flag Mercado Pago desligada no backend e proteções estruturais de recebível compartilhado | A0 | InfinitePay e InfiniteTap sem regressão. Mercado Pago indisponível com a flag desligada. |
| A2 | OAuth, PKCE, cofre, renovação e revogação | A1 | Checkpoint `ffb51644cc953ec885b712323a438b5d02a172e1`. Homologação PostgreSQL no schema real do Hub permanece gate futuro. |
| A3 | Isolamento por estabelecimento e unidade; interface de conexão | A2 | Tela única do Petmi Recebe lista InfinitePay e Mercado Pago. Cobrança Mercado Pago continua bloqueada. Aguardando aprovação. |
| A4 | Adapter Orders, link no drawer e na página pública | A1, A3 | Link gerado com fixture. Checkout externo continua bloqueado pela flag. |
| A5 | Cenários completos de concorrência, idempotência e regressão financeira | A1, A4 | Nenhuma origem, lote, Tap ou baixa manual gera duas cobranças ativas sobre o mesmo recebível. |
| A6 | Webhook, consulta, conciliação e estorno com fixtures | A4, A5 | Pagamento mockado alocado uma única vez. Método desconhecido não vira Pix. |
| A7 | Feature flags e rollout restrito | A2 a A6 | Clínica fora da allowlist não vê nem cria cobrança Mercado Pago. |
| A8 | Homologação externa do checkout | A7 e aprovação específica; caminho alternativo ao `service_error` pode ser aprovado depois | Pagamento de teste alocado, sem comissão do PetMi. Não autorizado agora. |
| A9 | Piloto com conta real autorizada | A8 e aprovação específica | Não autorizado agora. |

### Estimativa

Uma pessoa de engenharia, em dias úteis, sem contar homologação externa nem piloto:

| Fase | Estimativa |
|---|---|
| A1 | 3 a 5 dias |
| A2 | 3 a 5 dias |
| A3 | 2 a 3 dias |
| A4 | 4 a 5 dias |
| A5 | 2 a 3 dias |
| A6 | 3 a 4 dias |
| A7 | 1 a 2 dias |
| **A1 a A7, testáveis com mocks** | **18 a 27 dias** |
| A8 | 3 a 4 dias, somente depois do desbloqueio do checkout |
| A9 | Não estimado. Não autorizado. |

### A1 — Base multiprovedor

Generalizar, sem ligar cobrança Mercado Pago:

- `provider` aceitar `infinitepay` e `mercadopago`;
- contrato de provedor com capacidades; particularidades da InfinitePay permanecem no adapter;
- seleção de provedor no intent, reusando o canal `checkout_link`;
- `infinite_tap` permanece exclusivo da InfinitePay;
- flag `HUB_RECEBE_MERCADOPAGO_ENABLED` fail-closed, com recusa no backend;
- mesmo com a flag ligada, A1 ainda não cria cobrança Mercado Pago;
- buscas de intent, transação e estorno filtrarem clínica e provedor;
- nota do ledger conforme o provedor;
- método desconhecido não vira Pix;
- bloqueio estrutural de cobrança aberta sobre recebível compartilhado entre comanda e lote, qualquer provedor;
- InfinitePay continuar default enquanto o Mercado Pago estiver desligado;
- registros históricos InfinitePay permanecem consultáveis.

A5 continua responsável pelos cenários completos de concorrência, idempotência e regressão financeira.

**Aceite:** testes atuais do Recebe e do Tap passam. Mercado Pago indisponível com a flag desligada. Billing SaaS intacto.

### A2 — OAuth e credenciais

- Authorization code com PKCE S256 e `state` de uso único.
- Callback HTTPS próprio do Recebe.
- Access token e refresh token cifrados, com finalidades distintas no cofre.
- Renovação com lock por conexão e gravação atômica. Refresh token antigo não é reutilizado.
- Revogação local e webhook `mp-connect`: conexão desconectada, novas cobranças bloqueadas, cobranças abertas seguem para conciliação.
- `GET /users/me` grava `user_id` e impede troca silenciosa de conta na reconexão.
- Client ID, client secret e segredo de webhook próprios da aplicação PetMi Recebe.

**Aceite:** testes com fixture cobrem state inválido, PKCE, renovação concorrente, revogação e recusa de token do billing. Nenhuma credencial real é gravada.

### A2 — evidências desta entrega

- Checkpoint A1: `0107c7656d8857cce14b438ae9e1184dc1a479dd`.
- Checkpoint A2/A2.1: `ffb51644cc953ec885b712323a438b5d02a172e1`.
- Migrations 230–233 entram nesse checkpoint e continuam sem aplicação remota. A homologação PostgreSQL no schema real do Hub permanece gate obrigatório futuro.
- Flag de conexão: `HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED`, fail-closed e independente de `HUB_RECEBE_MERCADOPAGO_ENABLED`.
- Credenciais próprias: `HUB_RECEBE_MP_CLIENT_ID`, `HUB_RECEBE_MP_CLIENT_SECRET`, `HUB_RECEBE_MP_REDIRECT_URI`, `HUB_RECEBE_MP_WEBHOOK_SECRET`, `HUB_RECEBE_MP_ENVIRONMENT`. Sem fallback para o billing.
- Callback: `/api/public/recebe/mercadopago/oauth/callback`.
- Webhook A2: `/api/public/recebe/mercadopago/webhook` trata só `mp-connect`. Pagamentos ficam para A6.
- Troca silenciosa de conta na reconexão permanece bloqueada. A confirmação visual fica para A3.
- Mesma conta Mercado Pago em duas clínicas continua pendência de produto. O lookup de webhook devolve nulo se houver mais de uma conexão.

### A2.1 — correções desta entrega

- A revisão da A2 foi aceita. As correções da A2.1 foram incluídas no checkpoint `ffb51644cc953ec885b712323a438b5d02a172e1`.
- Renovação: o lease é adquirido antes da leitura da versão usada; a configuração é relida depois do lease; token já rotacionado não é renovado de novo; escritor obsoleto e lease expirado recusam persistência; renovação em andamento não sobrescreve reconexão nem desconexão posterior.
- Persistência: a RPC `hub_recebe_mp_rotate_oauth_credentials` grava versão, blobs cifrados e versão ativa na mesma transação. A RPC não recebe token em texto puro. Rotação remota sem persistência local continua em `reconnect_required`.
- Eventos `mp-connect`: processamento idempotente por `notification_id`. Evento antigo de `application.deauthorized` não invalida conexão mais recente. Ordem ou autenticidade indeterminada vai para `verification_required`. `application.authorized` isolado não marca a conta como conectada.
- Ciclo de vida interno: desativação (`charges_disabled`) impede novas cobranças e preserva credenciais de conciliação; desconexão definitiva exige ausência de operação financeira pendente e remove segredos OAuth de todas as versões; revogação externa impede novas cobranças e sinaliza conciliação manual. A interface fica para A3.
- Infraestrutura: o desenvolvimento usa o banco de staging. Os testes PostgreSQL da A1 usaram schemas simplificados em cluster temporário local e **não** equivalem à homologação no schema real do Hub. Nesta etapa não houve instalação de ferramenta, cluster temporário, Docker nem aplicação de migration.
- Jest Recebe + billing: 24 suítes PASS, 144 testes PASS, 20 testes PostgreSQL skipped sem URL local. `tsc --noEmit` PASS.
- Validado com mocks e revisão estática: renovação, lease, escritor obsoleto, eventos, desativação, desconexão e isolamento do billing.
- Ainda depende de PostgreSQL real no schema do Hub: atomicidade da RPC, grants/`search_path`, constraints 227–233 e concorrência com lock `FOR UPDATE`.
- Migrations 227–233 propostas e não aplicadas em ambiente remoto.

### A3 — Isolamento e interface de conexão

- Conexão no escopo da clínica no MVP. `unit_id` permanece disponível no schema, sem override por unidade até decisão.
- Uma conta Mercado Pago não se conecta a duas clínicas sem regra explícita. Proposta: unicidade de `user_id` ativo.
- Tela PetMi Recebe passa a listar InfinitePay e Mercado Pago, com conectar, reconectar e desconectar.
- RBAC: `hub.recebe.manage` para conexão; `hub.recebe.create` não conecta conta.

### A3 — evidências desta entrega

- Checkpoint A2: `ffb51644cc953ec885b712323a438b5d02a172e1`.
- A interface reutiliza Configurações → Petmi Recebe. Não há segunda extensão.
- A InfinitePay permanece com InfiniteTag, API Key, validade do link e aproximação.
- Mercado Pago aparece com status próprio, conectar, reconectar, desativar novas cobranças e desconectar definitivamente.
- O retorno OAuth volta para `/hub/configuracoes-sistema/petmi-recebe` com sucesso, cancelamento ou falha.
- A conta aparece pelo apelido e pelo final do identificador. Tokens e Client Secret não vão para a tela.
- `hub.recebe.manage` continua obrigatório nas ações sensíveis. `hub.recebe.create` não conecta conta.
- A flag de conexão permanece independente da flag de cobrança. Mercado Pago continua indisponível para criar cobrança.
- A regra de unicidade da conta Mercado Pago foi aprovada e implementada no código da A3, ainda sem aplicação remota da migration 234.
- Jest Recebe + billing: 26 suítes PASS, 166 testes PASS, 20 testes PostgreSQL skipped. Vitest Recebe: 11 PASS. Vitest hub-ui completo: 759 PASS e 2 falhas pré-existentes em `comandaListPreview.test.ts`. `tsc --noEmit` do backend: PASS. A H1 encontrou uso de `dirty` antes da declaração em `HubRecebeSettingsPage.tsx`. A H1.1 corrige essa ordem.
- A migration 234 de unicidade foi criada e permanece sem aplicação remota, junto com 227–233.
- Testes A3 cobrem sucesso, cancelamento, erro de callback, reconexão, revogação, verificação, desativação com pendência, desconexão permitida e bloqueada, grant ausente, isolamento, InfinitePay, flags e ausência de credencial na visão pública.

**Aceite:** testes de isolamento entre clínicas e unidades. A clínica sem grant ou sem flag não acessa a conexão.

### A3.1 — unicidade da conta Mercado Pago

Regra de produto aprovada e implementada nesta entrega. Não aplicada em staging nem em produção.

**Avaliação da restrição parcial.** Um índice único parcial só por lista de status **não** é suficiente. `authorization_in_progress` e `not_connected` podem conservar `mp_user_id` durante reconexão ou falha de callback. O predicado adotado ocupa a conta enquanto houver `mp_user_id` e `connection_status` for distinto de `disconnected`, com `provider = mercadopago` e `unit_id` nulo. A desconexão definitiva limpa o `mp_user_id` da configuração atual, sem apagar o histórico financeiro.

- Unidade: a conexão permanece no escopo da clínica. Unidades do mesmo estabelecimento compartilham a conexão com `unit_id` nulo.
- Unicidade: uma conta Mercado Pago ocupa no máximo um estabelecimento independente por vez.
- Reconectar a mesma conta no mesmo estabelecimento é permitido. Troca silenciosa continua bloqueada.
- `charges_disabled`, revogação externa e necessidade de reconexão **não** liberam o vínculo.
- A liberação exige desconexão definitiva e ausência de operação financeira pendente, inclusive pagamento aberto, estorno, contestação e pendência em aberto.
- Conflito devolve: `Esta conta Mercado Pago já está vinculada a outro estabelecimento no PetMi.` A mensagem não revela o outro estabelecimento.
- A clínica que perde a disputa não persiste credencial operacional. A conexão original permanece intacta.
- Banco: migration `234`, índice `uniq_hub_recebe_mp_user_occupying`, lock transacional por `mp_user_id` e a RPC `hub_recebe_mp_rotate_oauth_credentials` atualizada. O próximo número livre conferido foi 234, depois da 233.
- Transferência futura: só depois da desconexão definitiva na origem. Não há transferência automática.

#### Histórico financeiro após transferência

A implementação financeira completa permanece nas fases A4–A6. O contrato desta fase é:

- O dono de uma cobrança histórica é o `clinic_id`, o provedor e a versão da conexão gravados no intent no momento da criação.
- O `mp_user_id` atual **não** determina o proprietário de pagamento, estorno ou contestação anteriores.
- Webhook financeiro futuro deve localizar o intent pela referência da cobrança e só então usar a clínica e a versão registradas nesse intent.
- Consulta ou estorno no provedor depois da transferência ficam bloqueados se a clínica de origem não tiver mais credencial operacional. Não se usa o token da clínica que passou a deter a conta para agir em nome da origem.
- Se não houver caminho seguro para um cenário, a transferência correspondente permanece bloqueada até a resolução das operações abertas.

### A3 — plano de homologação controlada em staging

Este plano **não** deve ser executado sem autorização específica. A H1 e a H1.1 cobrem pré-checagens somente leitura, o registro dos acessos e a preparação fail-closed.

1. **SHA efetivo.** Confirmar branch `feat/hub-recebe-mercadopago` e o SHA aprovado. Staging API só com `./scripts/hub-staging-api-deploy.sh deploy <sha>`. Conferir `commitHash` e health. Não usar `railway up`.
2. **Migrations.** Ordem: 227, 228, 229, 230, 231, 232, 233, 234. A 234 depende de 227, 232 e 233. Nenhuma delas está aplicada remotamente nesta entrega.
3. **Pré-checagens somente leitura.** Conferir ausência de linhas `mercadopago` duplicadas por `mp_user_id`; conferir grants atuais de configs, secrets, states e da RPC 233; conferir que InfinitePay continua com `connection_status` nulo.
4. **Compatibilidade.** O backend A2 publicado não grava conexão Mercado Pago. A 234 não altera InfinitePay. Aplicar migrations antes do backend novo, ou no mesmo janela controlada, sem ligar cobrança Mercado Pago.
5. **Grants e RLS.** RPC 234 só `service_role`. `anon` e `authenticated` sem EXECUTE. Tabelas de states, secrets e configs permanecem sem acesso direto do cliente.
6. **Atomicidade das RPCs.** Rotação grava versão, secrets e `mp_user_id` na mesma transação. Falha de unicidade faz rollback e não deixa secret da clínica perdedora.
7. **Concorrência e unicidade.** Dois callbacks da mesma conta em clínicas diferentes: uma conecta, a outra recebe o conflito. Reconexão na origem continua válida. Conta desativada, revogada ou com reconexão necessária não libera o vínculo.
8. **RBAC autenticado.** `hub.recebe.manage` para conectar, reconectar, desativar e desconectar. `hub.recebe.create` não conecta. Leitura com `hub.recebe.read`.
9. **Regressão InfinitePay e InfiniteTap.** Link, aproximação, drawer e webhook InfinitePay inalterados. Flag de cobrança Mercado Pago permanece desligada.
10. **Rollback.** Desligar flags `HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED` e `HUB_RECEBE_MERCADOPAGO_ENABLED`. Reverter 234: dropar o índice e restaurar a RPC da 233. Não apagar histórico financeiro.
11. **Mercado Pago bloqueado para cobranças.** Mesmo com conta conectada, `HUB_RECEBE_MERCADOPAGO_ENABLED` permanece falso. Nenhuma Order, Preference ou chamada financeira.

### H1 / H1.1 — evidências de pré-checagem em staging

Consultas somente leitura. Nenhuma migration, merge, push, deploy, flag ou secret foi alterado.

**Acessos existentes, sem registrar credencial**

- Railway: sessão local da CLI em `~/.railway` e `./scripts/hub-staging-api-deploy.sh status`. O script entra em `backend/`, lista o deploy de `staging`/`backend` e confere health.
- GitHub/Vercel: `gh api` de deployments e status, com o acesso existente ao keyring. A CLI global da Vercel não é requisito.
- Supabase: projeto de staging identificado de forma explícita como `afstcbhcbrkvbihtjbww`. O vínculo padrão do diretório aponta para produção `jmfvoabsjxjjrxuzhxzh` e não autoriza escrita.

**SHAs conferidos em 23/12/2026**

- Branch `feat/hub-recebe-mercadopago`: `cde7fc0cec7c6715cc9605050b7e91c9a4c50251` até o patch do `dirty`.
- `origin/staging`: `3d7907d00e40de5467adcbcff1f14da28e50eb41`.
- API Railway staging: `0a3c75a0b4681807a2cf17fac90bfb613857583c`, health 200.
- Hub Vercel Preview de `origin/staging`: `3d7907d00e40de5467adcbcff1f14da28e50eb41`, status `success`.

**Flags no Railway staging**

- `HUB_RECEBE_ENABLED=true`
- `HUB_RECEBE_TAP_ENABLED=true`
- `HUB_RECEBE_MERCADOPAGO_ENABLED`, `HUB_RECEBE_MERCADOPAGO_OAUTH_ENABLED` e `HUB_RECEBE_MP_*` ausentes, com comportamento fail-closed.

**Banco de staging**

- Identidade confirmada: `afstcbhcbrkvbihtjbww`.
- Migrations `227`–`234` livres e não aplicadas. `223`–`226` existem no schema, mesmo fora de `supabase_migrations.schema_migrations`.
- Sem config Mercado Pago. InfinitePay permanece o único provedor. Cofre ainda com PK em `config_version_id` e `purpose = api_key`.
- Zero intents abertos. Três recebíveis tiveram mais de um intent ao longo do tempo, sem par simultâneo na janela conferida. Repetir imediatamente antes da `228`.

**Backup**

- Backup físico diário ativo. Último backup conferido: `2026-12-23T13:41:20.746Z`, status `COMPLETED`.
- PITR desativado. WAL-G ativo.
- Depois desse backup, a rechecagem somente leitura encontrou 0 atualizações de intents, 0 pagamentos novos, 0 transações novas e 0 atualizações de config do Recebe. Outros módulos de desenvolvimento paralelo ainda podem ter escrito depois desse horário.
- Não houve backup adicional, restore nem contratação nesta etapa.

**Validação local da H1.1**

- `dirty` declarado antes do `useEffect` que abre o card da InfinitePay.
- Renderização do componente real `HubRecebeSettingsPage`: 1 teste PASS, com InfinitePay, Mercado Pago e sem credencial na tela.
- Jest Recebe + billing: 28 suítes PASS, 179 testes PASS. PostgreSQL skipped.
- Vitest hub-ui: 760 PASS e 2 falhas pré-existentes em `comandaListPreview.test.ts`.
- `tsc --noEmit` do backend: PASS.
- `tsc --noEmit` do hub-web: 111 erros pré-existentes. Os 2 erros do `dirty` saíram.
- `vite build` do Hub: PASS.
- Guarda fail-closed: parse e identidade viva confirmaram `afstcbhcbrkvbihtjbww`. Produção, destino ausente e referência divergente abortam.
- O vínculo `supabase/.temp/project-ref` permanece em `jmfvoabsjxjjrxuzhxzh`.

### Proteção fail-closed para migrations futuras

Antes de qualquer escrita:

1. Exigir URL explícita do destino. Não usar só `supabase/.temp/project-ref` nem o nome do ambiente.
2. Abortar se a URL estiver ausente, se a referência não puder ser extraída, se a referência efetiva divergir de `afstcbhcbrkvbihtjbww` ou se `jmfvoabsjxjjrxuzhxzh` aparecer no destino.
3. Confirmar a identidade efetiva da sessão somente leitura. `current_database()` sozinho não distingue staging de produção.
4. Só então autorizar a migration, e ainda assim somente com autorização específica.

O verificador preparado é `./scripts/hub-recebe-assert-staging-db.sh`. Ele não aplica SQL de migration e não altera o vínculo atual do Supabase.

### Recuperação prevista para 227–234

Staging possui backup físico diário. PITR está desativado. Sem PITR, a recuperação volta ao backup físico e perde tudo o que foi gravado depois dele.

Horário do último backup conferido: `2026-12-23T13:41:20.746Z`. Imediatamente antes da H2, reler esse horário.

Alterações após o backup: na rechecagem da H1.1, as tabelas financeiras do Recebe não tinham escrita posterior. Isso não congela o banco. Desenvolvimento paralelo usa o mesmo staging.

Backup adicional imediatamente anterior à intervenção: possível com os recursos já existentes do projeto, somente se autorizado. Nesta etapa não houve backup, restore nem mudança de configuração.

Falha parcial, sem perda de histórico financeiro:

1. Parar a sequência na migration que falhou.
2. Reverter na ordem inversa, usando o rollback do cabeçalho de cada arquivo.
3. `234`: dropar `uniq_hub_recebe_mp_user_occupying` e restaurar a RPC da `233`.
4. `233`–`231`: remover RPC, eventos, states e leases só se ainda não houver conexão Mercado Pago operacional.
5. `230`: restaurar PK `(config_version_id)` só se não houver segredo OAuth.
6. `229`: reaplicar o bloco G da `205`.
7. `228`: restaurar `hub_recebe_guard_intent_insert` da `225` e os privilégios da `226`.
8. `227`: recriar CHECK só `infinitepay` apenas se não houver linha `mercadopago`.
9. Não apagar intents, transações, secrets históricos nem ledger.

Se o rollback pontual não bastar, o restore físico é o último recurso e exige autorização, porque descarta escritas posteriores ao backup, inclusive de outros módulos.

Desenvolvimento paralelo: anunciar a janela. Pausar escrita local e de staging durante as migrations. Preservar InfiniteTap, InfinitePay e billing SaaS.

### H2 / H3 — plano definitivo, ainda sem execução

**NO-GO agora.** Qualquer escrita em staging depende de autorização específica. A4 continua sem início.

**Integração das branches**

- Não usar o commit local `8bb00f94`.
- A feature está à frente de `origin/staging` e sem conflito de merge com esse SHA.
- Fast-forward de `staging` até o SHA candidato, só depois de autorização de merge/push.
- Não promover para `main` nesta fatia.
- Preservar InfiniteTap já presente em staging.

**SHA candidato**

O patch do `dirty` precisa estar no SHA candidato. Sem ele, o Hub publicado derruba a página Petmi Recebe. O checkpoint atual da H1.1 está no working tree sobre `cde7fc0c` e ainda não foi commitado. A API e o Hub devem publicar o mesmo SHA depois desse commit.

**Ordem, cada passo com autorização**

1. Rodar `./scripts/hub-recebe-assert-staging-db.sh` com URL explícita de staging. Abortar se o destino falhar.
2. Reler o último backup físico e, se autorizado, pedir backup adicional pelos recursos existentes.
3. Repetir a pré-checagem somente leitura de intents abertos e sobreposição de recebíveis.
4. Aplicar `227`, `228`, `229`, `230`, `231`, `232`, `233`, `234`, nessa ordem, no projeto `afstcbhcbrkvbihtjbww`.
5. Conferir objetos, grants e CHECK. A `229` entra junto com o backend que já recusa método desconhecido.
6. Publicar a API com `./scripts/hub-staging-api-deploy.sh deploy <sha>`, flags Mercado Pago ausentes ou diferentes de `true`.
7. Publicar o Hub pelo push em `staging`. Conferir SHA por `gh`, sem depender da CLI Vercel.
8. Recarregar o schema e conferir health, SHA, InfinitePay e InfiniteTap.

**Compatibilidade na transição**

O backend publicado continua gravando só InfinitePay. A `227` amplia o CHECK e permanece compatível. A `230` troca a PK do cofre; o backend antigo segue válido enquanto houver um `api_key` por versão. Se o schema novo e o processo antigo divergirem, manter InfinitePay, deixar as flags Mercado Pago fail-closed e reverter só o objeto incompatível.

**Testes, descritos para aprovação antes de qualquer escrita**

- PostgreSQL no schema real: grants da RPC, lock, unicidade concorrente e rollback da clínica perdedora. Sem banco temporário e sem pagamento real.
- RBAC autenticado: `hub.recebe.read` lê, `hub.recebe.manage` gerencia, `hub.recebe.create` não conecta. Isolamento entre duas clínicas de homologação.
- RPC de rotação e unicidade: mesma conta em dois estabelecimentos; reconexão na origem; conta desativada continua ocupando o vínculo.
- Regressão InfinitePay, InfiniteTap e billing SaaS, com cobrança Mercado Pago bloqueada.
- Nenhum OAuth externo, Order, Preference ou cobrança com dado real nesta homologação de schema.

**GO somente se**

- Patch do `dirty` no SHA candidato.
- Guarda fail-closed confirmou `afstcbhcbrkvbihtjbww`.
- SHA da API e do Hub iguais ao candidato.
- Migrations `227`–`234` aplicadas e conferidas.
- Flags Mercado Pago fail-closed.
- InfinitePay, InfiniteTap e billing intactos.
- Unicidade e RPC homologadas no schema real.
- Zero cobrança Mercado Pago.

### A4 — Adapter Orders e links

- Adapter `mercadopago` implementa criação de Order, `checkout_url`, consulta, cancelamento e idempotência `X-Idempotency-Key`.
- Sem `marketplace_fee`.
- `processing_mode=manual`, `type=online`.
- Intent guarda id da Order, referência externa e versão da conexão.
- Drawer **Cobrar — Comanda** e página pública mostram o provedor da cobrança.
- Preferences não é chamada pelo produto.

Pendência de produto, sem bloquear o adapter mockado: `payer.email` é obrigatório na documentação de Orders. Não usar e-mail fictício. Se o tutor não tiver e-mail, a regra de produção precisa de decisão antes do piloto.

**Aceite:** fixture cria link de comanda e de lote. Flag do Mercado Pago desligada impede a chamada externa.

### A4 — encerrada localmente, migration 236 ainda não aplicada

A A4 foi aprovada oficialmente. A implementação usa o contrato de Orders validado no laboratório: `POST /v1/orders`, `GET /v1/orders/{id}`, `X-Idempotency-Key`, `type=online`, `processing_mode=manual`, `checkout_url` devolvida pelo provedor, `currency` na resposta, sem `marketplace_fee` e sem Preferences. O laboratório comprovou criação sem `payer.email`; o Hub não inventa e-mail. A página pública aponta para o checkout do provedor da cobrança e mostra o nome correspondente.

A migration `236_hub_recebe_mp_order_fields.sql` adiciona `provider_order_id` e `provider_external_reference`. Ainda não foi aplicada.

Cancelamento externo de Order não foi homologado no laboratório. Por isso a A4 não invalida a cobrança no Mercado Pago, não trata expiração local como prova de impagabilidade e bloqueia troca de provedor, novo link e cancelamento local enquanto a Order puder continuar pagável.

A criação da Order não confirma pagamento e não liquida comanda nem recebível. Inbox e confirmação de pagamento Mercado Pago permanecem bloqueados mesmo com a flag de cobrança ligada. Webhook, conciliação e matriz completa de concorrência ficam para A5 e A6. Replay de idempotência e cancelamento externo continuam sem evidência de laboratório.

`product_status` passa a considerar InfinitePay e Mercado Pago na configuração operacional do produto. A elegibilidade efetiva continua em `checkout.eligible_providers` e não depende só desse status. Lista vazia de elegíveis não reabilita InfinitePay. Pedido de cobrança sem provedor explícito escolhe o provedor elegível no backend; não assume InfinitePay. Recovery de `creation_unknown` consulta a Order quando o id existe e não reenvia o POST enquanto o replay externo não estiver homologado. A homologação externa desse replay permanece pendente.

Resultados finais da A4, locais e com mocks:

- Jest focado: 160 PASS / 0 FAIL, incluindo adapter Orders, A4, InfinitePay, InfiniteTap e billing SaaS.
- Vitest do checkout unificado e do drawer real: 14 PASS / 0 FAIL.
- Typecheck do backend: PASS.
- Typecheck do hub-web: 111 erros preexistentes em 66 arquivos, sem regressão nova da A4.
- Build do Hub: PASS.
- Sem OAuth externo, Order real, flag remota, migration aplicada, push ou deploy.

### A5 — Idempotência e duplicidade

Reusar e ampliar os bloqueios atuais:

- um intent aberto por origem, qualquer provedor;
- mesma chave de idempotência devolve a mesma Order;
- `creation_unknown` reconsulta antes de criar outra cobrança;
- link InfinitePay e link Mercado Pago não coexistem na mesma origem;
- o bloqueio estrutural de recebível compartilhado já entra na A1; a A5 cobre os cenários completos de corrida, idempotência e regressão;
- baixa manual com link aberto continua exigindo ciência do link ativo;
- Tap aberto continua bloqueando link e baixa manual na mesma comanda;
- pagamento confirmado, não alocado, em revisão ou estornado continua bloqueando nova cobrança.

**Aceite:** integração PostgreSQL cobre as combinações acima e preserva os testes da migration 225.

### A5 — entrega local, ainda sem commit

A A5 foi aprovada conceitualmente. O commit local antecede a publicação conjunta com a A4 e a homologação PostgreSQL em staging.

A A5 reutiliza as proteções das migrations 225, 228 e 229. A migration `237_hub_recebe_a5_mp_unresolved_guards.sql` inclui `expired` do Mercado Pago no índice de origem ativa e no bloqueio de recebível compartilhado. Ainda não foi aplicada.

A flag `HUB_RECEBE_MERCADOPAGO_ENABLED` sozinha não libera Order. O pipeline financeiro permanece fail-closed até a A6. `HUB_RECEBE_MERCADOPAGO_TEST_PIPELINE` só vale com `JEST_WORKER_ID`; `NODE_ENV=test` sozinho não libera cobrança.

Baixa manual e settle da comanda recusam recebimento enquanto houver cobrança Mercado Pago `creating`, `creation_unknown`, `open` ou `expired`. O Hub não supersede nem cancela essa Order. InfinitePay mantém a ciência do link ativo.

HTTP 4xx da criação, exceto 401/403 de credencial, permanece `creation_unknown`. Sem `provider_order_id`, o POST não é reenviado. Se a Order voltar do provedor e a persistência local falhar, o Hub grava o id e mantém `creation_unknown`. `creating` antigo vira `creation_unknown` sem novo POST.

O fechamento do caixa transfere comandas ao Financeiro e não liquida a cobrança pendente. Estabelecimentos sem Recebe seguem o mesmo fechamento.

Risco residual para a A6: um link InfinitePay pode continuar pagável depois da ciência e da baixa manual. Esse fluxo não foi redesenhado nesta entrega.

Os testes PostgreSQL reais ficam para a homologação autorizada em staging:

1. Aplicar 236 e 237 somente no staging autorizado.
2. Rodar a matriz da 225 já existente.
3. Cobrir corrida MP×MP, MP×InfinitePay, MP×Tap, comanda×lote, `creation_unknown` e `expired` MP.
4. Não criar Order real nem ligar flags publicadas.

**GO/NO-GO para encerrar a A5:** pendente da publicação conjunta e da homologação PostgreSQL em staging. A A5 não está encerrada.

### A6 — Webhook, consulta, conciliação e estorno

- Rota `/api/public/recebe/mercadopago/webhook`, HMAC da aplicação do Recebe, inbox antes do ACK.
- Webhook é sinal. A confirmação consulta a Order e o pagamento com o token da conexão do intent.
- Validar `application_id`, `user_id` recebedor e valor.
- Dedupe por notificação, sem ocultar mudança de status.
- Job de conciliação consulta intents `open` do Mercado Pago. O Recebe hoje não tem sweep equivalente.
- Estorno: registrar o evento do provedor e abrir pendência. A baixa do ledger não é automática. Reembolso iniciado pelo Hub fica fora do MVP até decisão.
- Método sem correspondente no ledger vai para revisão.

**Aceite:** fixture de Pix e cartão aloca uma vez. Webhook duplicado não duplica ledger. Assinatura inválida é recusada. Evento do billing não entra na inbox do Recebe.

### A7 — Flags e rollout

Controles independentes, todos fail-closed:

1. `HUB_RECEBE_ENABLED`
2. grant `recebe`
3. RBAC
4. `HUB_RECEBE_MERCADOPAGO_ENABLED`
5. allowlist de clínicas
6. conexão Mercado Pago `ready`

InfinitePay e InfiniteTap não dependem da flag do Mercado Pago.

**Aceite:** clínica fora da allowlist cobra só pelos meios já existentes. Desligar a flag impede nova cobrança Mercado Pago e preserva consulta e conciliação das cobranças já abertas.

### A8 — Homologação externa

A8 continua sem autorização. A homologação externa não depende obrigatoriamente da resolução do `service_error` no laboratório. Um caminho alternativo poderá ser aprovado depois. Quando houver aprovação específica:

- contas de teste;
- pagamento, webhook, consulta, taxas e líquido;
- cancelamento e pagamento tardio;
- regressão direcionada de InfinitePay, InfiniteTap e billing.

### A9 — Piloto real

Não autorizado. Quando for aprovado: um estabelecimento autorizado, cobrança de baixo valor, sem comissão do PetMi, allowlist única, rollback pela flag.

## Migrations

A numeração é conferida no início de cada fase. A sequência antiga 227–236 **não** fica reservada como definitiva.

Migrations propostas, ainda não aplicadas em staging nem em produção:

| Nº | Conteúdo | Fase |
|---|---|---|
| 227 | `provider` aceitar `mercadopago`, preservando linhas `infinitepay` | A1 |
| 228 | Bloqueio de cobrança cruzada entre origens para todos os provedores | A1 |
| 229 | Alocação recusa método desconhecido; nota padrão segue o provedor | A1 |
| 230 | Segredos OAuth com finalidades `api_key`, `oauth_access_token` e `oauth_refresh_token`; chave `(config_version_id, purpose)` | A2 |
| 231 | States OAuth de uso único e lease de renovação, já com RLS e grants restritos | A2 |
| 232 | Estados internos da conexão Mercado Pago, inclusive `charges_disabled` e `verification_required` | A2 |
| 233 | RPC atômica de rotação OAuth, época da conexão e eventos `mp-connect` idempotentes | A2.1 |
| 234 | Unicidade operacional de `mp_user_id` e RPC de rotação com conflito seguro | A3 |

As fases seguintes criarão migrations incrementais com o próximo número livre na data da implementação.

Toda função financeira alterada preserva idempotência, lock e execução só por `service_role`.

## Riscos

| Risco | Impacto | Tratamento |
|---|---|---|
| Checkout externo continua em `service_error` | Homologação e piloto ficam bloqueados | Seguir A1–A7 com mocks. Não criar cobrança nova no laboratório. |
| Orders com OAuth de terceiro falhar só no pagamento | Adapter pronto sem checkout homologado | Manter Orders como prioritário. Preferences não substitui a arquitetura. |
| Comissão involuntária | Recebimento deixa de ser integral | Não enviar `marketplace_fee`. Conferir taxa da aplicação depois do pagamento homologado. |
| Mistura com billing | Assinatura alterada ou token da plataforma usado no Recebe | Aplicação, rota, segredo e inbox separados. |
| Refresh token concorrente | Conta desconectada | Lock por conexão. |
| Conta igual em duas clínicas | Webhook na clínica errada | Unicidade de `user_id` ativo. |
| Link de outro provedor sobre o mesmo recebível | Cobrança duplicada | Generalizar o bloqueio da 225. |
| Método desconhecido virar Pix | Ledger incorreto | Exigir método conhecido ou mandar para revisão. |
| Alterar funções da 225 | Regressão do InfiniteTap | Testes de concorrência do Tap em toda fase que tocar bloqueio. |
| `payer.email` obrigatório | Tutor sem e-mail | Decisão de produto antes do piloto. Sem e-mail fictício. |
| Flag ligada cedo demais | Cobrança real sem homologação | Allowlist e flag fail-closed. Piloto não autorizado. |

## Estratégia de testes

Durante cada fase: testes do módulo. Playwright só filtrado, em chat de smoke. Regressão completa só no gate, depois de SHA estável.

| Camada | O que cobre | Quando |
|---|---|---|
| Unitário | Adapter com fixture, OAuth, HMAC, mapeamento de status, método desconhecido, sanitização | A1–A7 |
| Integração PostgreSQL | Constraints novas, isolamento, concorrência, idempotência de alocação, privilégios | A1, A5, A6 |
| Interface | Dois provedores, drawer, página pública, conexão | A3, A4, A7 |
| Regressão InfinitePay e InfiniteTap | Testes atuais do Recebe | Toda fase que tocar o módulo |
| Homologação externa | Checkout, pagamento, webhook real de teste | Somente A8 |
| Piloto | Conta real autorizada | Somente A9, ainda não autorizado |

## Fora desta etapa

- A3 e fases seguintes, até nova aprovação.
- Nova Order ou Preference no laboratório.
- Uso de credencial real ou OAuth externo.
- Alteração da aplicação, do modelo de integração ou do billing.
- Migration, deploy de staging ou de produção.
- Point físico e pagamento por aproximação do Mercado Pago.
- Piloto com estabelecimento real.
- Alteração do laboratório.

## Pendências que não bloqueiam A1

| # | Pendência | Proposta para o MVP |
|---|---|---|
| 1 | Troca de provedor com cobrança aberta | Cancelar localmente e manter pagamento tardio em revisão. |
| 2 | Boleto e saldo em conta | Não oferecer no checkout do MVP. Se aparecerem, revisão. |
| 3 | Reembolso iniciado pelo Hub | Fora do MVP. Registrar estorno externo. |
| 4 | Mesma conta Mercado Pago em duas clínicas | Bloquear. |
| 5 | Provedor preferencial por unidade | Clínica no MVP. Unidade depois. |
| 6 | Tutor sem e-mail | Sem e-mail fictício. Decidir antes do piloto. |
| 7 | `service_error` do checkout | Pendência de homologação externa. |

## Pendências obrigatórias para rollout futuro

- Verificar cobranças históricas simultâneas sobre recebíveis compartilhados antes da aplicação da migration 228.
- Planejar a ordem de aplicação da migration 229 e do deploy do backend, para evitar classificação incorreta de métodos por versões antigas.
- Manter a matriz completa de concorrência multiprovedor como gate da A5.
- Os testes PostgreSQL da A1 usaram schemas simplificados em cluster temporário e não homologam o schema real do Hub.
- As migrations 227–234 foram aplicadas em staging na H2. A H3 validou a RPC 234, os grants e a unicidade no PostgreSQL real. Produção permanece sem essas migrations.
- A página publicada do Recebe em staging foi homologada manualmente pela responsável pelo produto. A proteção da Vercel não foi alterada.
- A migration 235 corrige `handle_user_delete()` só no staging. A mesma definição defeituosa aparece no histórico e nos dumps do repositório; produção não foi acessada. Levar a correção a produção exige avaliação e entrega futura e independente. `handle_new_user()` permanece dívida técnica separada e não entra nesta correção.

## H3 — Homologação funcional da base multiprovedor em staging

**Data:** 23/12/2026.  
**SHA de referência:** `a9cf70f5febf76e001cf67214c6f90c1c4e83b10`.  
**Escopo:** fixtures isoladas, PostgreSQL real, RBAC autenticado, regressão local e tentativa de abrir a página publicada. Sem produção, sem OAuth externo, sem flag Mercado Pago, sem Order, Preference ou cobrança.

### Pré-condições

| Checagem | Evidência | Resultado |
|---|---|---|
| SHA Railway, Vercel e `origin/staging` | API `commitHash`, deployment `PetMi / staging` e `origin/staging` em `a9cf70f5` | PASS |
| `origin/main` preservada | `16ad6f350674ba76e5405aa17d49594d4cc2d97a` | PASS |
| Guarda fail-closed | `OK staging_ref=afstcbhcbrkvbihtjbww database=postgres` | PASS |
| Projeto staging | URL e sessão efetiva em `afstcbhcbrkvbihtjbww`. O vínculo local do diretório continua `jmfvoabsjxjjrxuzhxzh` e não foi usado | PASS |
| Migrations 227–234 | RPC 234, índice `uniq_hub_recebe_mp_user_occupying`, states 231, events 233, `connection_status` e `connection_epoch` presentes | PASS |
| Flags | `HUB_RECEBE_ENABLED=true`, `HUB_RECEBE_TAP_ENABLED=true`, flags Mercado Pago OAuth e cobrança ausentes | PASS |
| Dump lógico da H2 | arquivo modo `600`, diretório `700`, 3528863 bytes, sha256 `085bc526f7b9895fd98a03e7c09eea3c2fbce3cc330f314ebcb4b93786a948fb`. `pg_restore -l` com cliente 18 listou o TOC. Restore não executado | PASS |

### Fixtures

Clínicas H3 `46bcea64-744f-401f-b45e-6756be25a543` e `c83f5f2a-6d86-461f-8d58-026b42296722`, CNPJs fictícios `39000000000191` e `39000000000272`, usuários `h3.homolog.*@petmi.test`. Sem tutor, pet, pagamento real ou credencial Mercado Pago. Contas fictícias `h3-fictitious-mp-user-900001` e `h3-fictitious-mp-user-900002`. Blobs sintéticos apenas.

### Matriz

| Requisito | Teste | Camada | Evidência | Resultado |
|---|---|---|---|---|
| Grants da RPC | `routine_privileges` e `SET ROLE` | PostgreSQL real | EXECUTE só `postgres` e `service_role`. `anon` e `authenticated` recusados | PASS |
| Rotação e ponteiro | duas rotações na clínica A | PostgreSQL real | ponteiro avançou, época 1→2, versão anterior sem segredo OAuth | PASS |
| Atomicidade e rollback | CHECK inválido no meio da RPC e escritor obsoleto | PostgreSQL real | versões, segredos e ponteiro intactos após a falha | PASS |
| Concorrência | duas clínicas e o mesmo `mp_user_id` fictício | PostgreSQL real | A venceu, B perdeu, B sem segredo operacional | PASS |
| Reconexão na origem | mesma conta na clínica vencedora | PostgreSQL real | status `connected` na origem | PASS |
| Estados que ocupam | `charges_disabled`, `revoked`, `reconnect_required` | PostgreSQL real | a outra clínica continuou bloqueada e sem segredo | PASS |
| Pendência impede desconexão | `POST /disconnect` com intent MP `open` | autenticado | HTTP 409 `RECEBE_MP_DISCONNECT_BLOCKED_PENDING_OPS` | PASS |
| Liberação segura | `POST /disconnect` sem pendência | autenticado | HTTP 200, `disconnected`, segredos 0, vínculo livre | PASS |
| Histórico financeiro | intent da origem depois da transferência do vínculo | PostgreSQL real | intent permaneceu na clínica A e na versão original | PASS |
| `hub.recebe.read` | CASSISTANT `GET /recebe/status` | autenticado | HTTP 200, flags MP falsas | PASS |
| `hub.recebe.manage` com flag OAuth desligada | CADMIN `POST /oauth/start` | autenticado | HTTP 403 `RECEBE_MERCADOPAGO_OAUTH_DISABLED`, zero state | PASS |
| `hub.recebe.create` não conecta nem desconecta | CASSISTANT em start e disconnect | autenticado | HTTP 403 | PASS |
| Isolamento | CADMIN B lê status, conexão e intents da clínica A | autenticado | HTTP 403 | PASS |
| Segredos fechados | PostgREST e `SET ROLE` no cofre | autenticado + PostgreSQL | SELECT vazio ou zero linhas | PASS |
| API sem credencial | `GET` status e connection | autenticado | nenhum token, ciphertext ou secret na resposta | PASS |
| Cobrança MP com flag desligada | CFINANCE `POST /recebe/intents` `provider=mercadopago` | autenticado | HTTP 403 `RECEBE_MERCADOPAGO_DISABLED`, zero intent novo. A recusa ocorre antes do adapter | PASS |
| InfinitePay | Jest `infinitePayProvider` e `recebeSecrets`; leitura SQL de metadados; config preexistente | local + PostgreSQL | testes PASS; 3 segredos `api_key` com last4; config `9e0921c0-...` permaneceu `ready` | PASS |
| InfiniteTap | Jest Tap do módulo Recebe; `GET` status H3 | local + autenticado | suíte PASS; `tap_env_enabled=true`, `tap_enabled=false` na fixture sem InfinitePay | PASS |
| Billing SaaS | Jest billing; `GET /subscription` da clínica H3 | local + autenticado | 16 testes PASS; leitura autenticada sem campo do Recebe | PASS |
| Página publicada | validação manual da responsável pelo produto em staging | interface publicada | desktop, mobile, expansão dos cards, InfinitePay, bloqueio de conexão Mercado Pago e ausência de credenciais. Proteção da Vercel não foi alterada nem contornada | PASS |
| Teste PG placeholder | `recebeMercadoPagoUniqueness.pg.integration.test.ts` | não executado | o arquivo continua `describe.skip`; a H3 executou o equivalente no schema real por SQL/API | não executado |
| Concorrência Tap em cluster local | `recebeTapConcurrency.pg.integration.test.ts` | não executado | exige banco descartável local; fora do staging compartilhado | não executado |

Jest Recebe local: 24 suítes, 150 testes, PASS. Vitest hub-ui Recebe: 8 testes, PASS. Billing: 2 suítes, 16 testes, PASS.

### Limpeza

Configs, versões, secrets, states, events, intents, grants, unidades e clínicas H3 foram removidos pelos IDs registrados. Clínicas voltaram a 12, intents a 12, hashes de IDs preexistentes iguais ao baseline, InfinitePay intacta, zero cobrança e zero config Mercado Pago. Flags Mercado Pago continuaram ausentes.

A primeira exclusão dos quatro usuários Auth H3 falhou: Admin API `Database error deleting user` e `record "old" has no field "user_metadata"` no trigger `on_auth_user_deleted` / `handle_user_delete()`. Os usuários foram banidos até a correção.

### Investigação do trigger `handle_user_delete()`

| Item | Achado |
|---|---|
| Função vigente no staging, antes da 235 | `SECURITY DEFINER`, owner `postgres`, sem `search_path`. Lia `OLD.raw_user_meta_data->>'role'` e, se nulo, `OLD.user_metadata->>'role'`. Se o papel fosse `clinic` ou `vet`, só atualizava `updated_at`. |
| Trigger | `on_auth_user_deleted` BEFORE DELETE em `auth.users`, habilitado. |
| Estrutura real de `auth.users` | Existe `raw_user_meta_data`. Não existe `user_metadata`. |
| Referências `OLD`/`NEW` | `OLD.raw_user_meta_data`, `OLD.user_metadata`, `OLD.id`. Não usa `NEW`. |
| Causa | Os quatro usuários H3 não tinham `role` em `raw_user_meta_data`, então a função sempre lia o campo inexistente e abortava a exclusão. |
| Origem | `backend/database_migrations/petimi_vet/create_auth_triggers.sql`, commit inicial `7c6b8b33` de 29/10/2025. Preexistente à integração Mercado Pago. |
| Efeitos | Não apaga clínica, veterinário, `clinic_users` nem histórico. Os IDs H3 já não tinham vínculo residual nessas tabelas. |
| Produção | A mesma referência inválida está em `supabase/migrations/petivet_prod_structure.sql` e nos bootstraps do repositório. O banco de produção não foi acessado nem alterado. |
| `handle_new_user()` | Também lê `NEW.user_metadata`, mas engole o erro em `EXCEPTION`. Não foi alterada nesta correção pontual. |

### Migration 235 e limpeza Auth

A próxima numeração livre conferida no repositório foi **235**. Não havia arquivo `235_*`. A migration `backend/database_migrations/petimi_hub/235_fix_handle_user_delete_auth_metadata.sql` é independente do Mercado Pago. Remove só a leitura de `OLD.user_metadata`, preserva a lógica de clínica e veterinário, `SECURITY DEFINER`, grants e o trigger, e define `search_path = public`. Testes: `backend/src/__tests__/handleUserDeleteMigration.unit.test.ts`, 5 PASS.

Aplicada somente em staging, depois da guarda fail-closed e da confirmação de `afstcbhcbrkvbihtjbww`. Em seguida, os quatro IDs registrados foram excluídos pela Admin API do Supabase Auth, sem `DELETE` SQL e sem filtro por e-mail.

| ID Auth H3 | Resultado Admin API |
|---|---|
| `0661be49-e592-4c7e-8a08-23f0a4abac26` | HTTP 200 |
| `67952b73-84ff-4713-a049-4545bd2ca95a` | HTTP 200 |
| `f763cde7-88fd-4c73-9238-a28424094aa6` | HTTP 200 |
| `9c2d25c7-e104-4f09-aa48-fb7c577048d2` | HTTP 200 |

Ausência confirmada: os quatro usuários, identities, sessions, refresh tokens, `clinic_users`, clínicas H3 e clínicas cujo `id` coincidia com esses usuários.

### Baseline final do staging

| Item | Valor |
|---|---|
| Clínicas | 12, hash de IDs igual ao baseline da H3 |
| Intents | 12, hash de IDs igual ao baseline da H3 |
| Config InfinitePay | `9e0921c0-d148-4d89-b5d5-b90251bfbd68` / clínica `d1a0a111-1111-4111-8111-111111111111` / `ready` |
| Configs, secrets OAuth e intents Mercado Pago | 0 |
| Usuários Auth | 36, antes 40; a diferença são só os quatro IDs H3 |
| Flags | Recebe e Tap `true`; OAuth e cobrança Mercado Pago ausentes |
| SHA API / `origin/staging` | `a9cf70f5febf76e001cf67214c6f90c1c4e83b10` |
| `origin/main` | `16ad6f350674ba76e5405aa17d49594d4cc2d97a` |

### Checkpoint final da H3

**Aprovação:** 23/12/2026. A H3 está **oficialmente aprovada e encerrada**.

Os resultados técnicos da H3 permanecem aceitos: PostgreSQL real, RBAC, concorrência, isolamento e bloqueio de cobrança. A homologação visual manual da responsável pelo produto está **PASS**. A migration 235 foi aplicada somente no staging `afstcbhcbrkvbihtjbww`. A limpeza integral das fixtures, inclusive os quatro usuários Auth, está concluída. O baseline financeiro foi preservado: 12 clínicas e 12 intents com hashes iguais ao baseline, InfinitePay intacta, zero configuração e zero cobrança Mercado Pago.

A correção de `handle_user_delete()`, os testes `handleUserDeleteMigration.unit.test.ts` e esta documentação entram em commit independente da implementação Mercado Pago. O laboratório permanece fora desse commit. Produção e `main` não foram alteradas.

Levar a correção de `handle_user_delete()` para produção exige avaliação futura e entrega independente, depois de conferir a definição efetiva em produção. `handle_new_user()` permanece dívida técnica separada, com a mesma referência inválida hoje mascarada pelo `EXCEPTION`, e não será corrigida nesta entrega.

## Aprovação

A1 foi aprovada e registrada no SHA `0107c7656d8857cce14b438ae9e1184dc1a479dd`. A2 e A2.1 foram aprovadas e registradas no SHA `ffb51644cc953ec885b712323a438b5d02a172e1`. A3 e A3.1 foram registradas no SHA `cde7fc0cec7c6715cc9605050b7e91c9a4c50251`. A H2 publicou `a9cf70f5febf76e001cf67214c6f90c1c4e83b10` em staging. A H3 foi aprovada e encerrada formalmente no commit `2b05ef043c04f06e8c127c664114a70cebd25957`. A A4 foi aprovada oficialmente e registrada no SHA `f946447449c8e2c97b7e8e3ee0246bf19fc3ee50`. A A5 foi aprovada conceitualmente e ainda não está encerrada. A6 a A9, produção e experimentação financeira no laboratório continuam sem autorização. O Mercado Pago não está homologado para pagamentos reais.
