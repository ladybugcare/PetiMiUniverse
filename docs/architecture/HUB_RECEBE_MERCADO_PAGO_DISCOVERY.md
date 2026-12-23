# Discovery — PetMi Recebe + Mercado Pago

**Status:** discovery aprovado quanto às decisões de produto, com as ressalvas da Fase 0. A1 foi aprovada no checkpoint `0107c7656d8857cce14b438ae9e1184dc1a479dd`. A2 e A2.1 foram aprovadas no checkpoint `ffb51644cc953ec885b712323a438b5d02a172e1`, com ressalva de homologação PostgreSQL no schema real do Hub. A3 e A3.1 foram registradas no SHA `cde7fc0cec7c6715cc9605050b7e91c9a4c50251`. A H2 publicou `a9cf70f5febf76e001cf67214c6f90c1c4e83b10` em staging. A H3 foi aprovada e encerrada formalmente. A A4 foi aprovada oficialmente no SHA `f946447449c8e2c97b7e8e3ee0246bf19fc3ee50`. A A5 foi aprovada conceitualmente e segue para commit, publicação conjunta e homologação PostgreSQL. A A5 ainda não está encerrada. A6 a A9 continuam sem autorização. O Mercado Pago não está homologado para pagamentos reais. O plano está em [HUB_RECEBE_MERCADO_PAGO_IMPLEMENTATION_PLAN.md](./HUB_RECEBE_MERCADO_PAGO_IMPLEMENTATION_PLAN.md). A experimentação financeira do laboratório está pausada. O `service_error` do checkout permanece pendência de homologação externa. Os testes PostgreSQL da A1 usaram schemas simplificados em cluster temporário e não equivalem à homologação no schema real do Hub.

**Decisão definitiva, 22/12/2026:** o MVP segue com **OAuth centralizado e PKCE**. A economia estimada do modelo de credenciais próprias não justifica a incerteza contratual nem a complexidade adicional de configuração para os clientes. A investigação sobre credenciais próprias fica preservada como documentação histórica e esse modelo não será oferecido em produção. Detalhes na seção [Decisão definitiva e histórico das credenciais próprias](#decisão-definitiva-e-histórico-das-credenciais-próprias).
  95|
**Data:** 22/12/2026.  
**Base auditada:** branch `staging`, SHA `d243841d9ab67ae5881f898256cb2a2fd1c0fc51`.  
**Branch de trabalho:** `feat/hub-recebe-mercadopago`.  
**Laboratório:** [experiments/mercadopago-recebe-poc](../../experiments/mercadopago-recebe-poc/README.md).  
**Escopo:** Mercado Pago como segundo provedor do add-on PetMi Recebe, para cobrança ao tutor. Distinto da assinatura SaaS do Hub, que também usa Mercado Pago.

Documentos relacionados:

- [ADR_HUB_RECEBE_INFINITEPAY.md](./ADR_HUB_RECEBE_INFINITEPAY.md)
- [HUB_RECEBE_INFINITETAP_DISCOVERY.md](./HUB_RECEBE_INFINITETAP_DISCOVERY.md)
- [HUB_RECEBE_INFINITETAP_IMPLEMENTATION_PLAN.md](./HUB_RECEBE_INFINITETAP_IMPLEMENTATION_PLAN.md)
- [HUB_PLATFORM_BILLING_PHASE1B_INVARIANTS.md](./HUB_PLATFORM_BILLING_PHASE1B_INVARIANTS.md)
- [Histórico: viabilidade do modelo de credenciais próprias](../../experiments/mercadopago-recebe-poc/docs/VIABILIDADE_CREDENCIAIS_PROPRIAS.md)
- [Histórico: plano de configuração do Mercado Pago no Hub com credenciais próprias](../../experiments/mercadopago-recebe-poc/docs/CONFIGURACAO_HUB_CREDENCIAIS.md)
- [Configuração da aplicação, OAuth e credenciais](../../experiments/mercadopago-recebe-poc/docs/CONFIGURACAO_APLICACAO.md)
- [Endereço HTTPS do laboratório](../../experiments/mercadopago-recebe-poc/docs/TUNEL_HTTPS.md)

## Decisão definitiva e histórico das credenciais próprias

### Decisões definitivas

| Decisão | Definição |
|---|---|
| Conexão da conta | OAuth centralizado com PKCE. |
| Aplicação Mercado Pago | Aplicação PetMi Recebe, independente da aplicação do billing SaaS. |
| Destino do dinheiro | Recebimento diretamente na conta do estabelecimento. |
| Comissão | Nenhuma comissão da Ladybug Labs. |
| Checkout Pro | API de Orders. |
| Preferences | Apenas referência histórica. |
| Point físico | Etapa posterior. |
| Point Tap | Fora do MVP. |
| Credenciais próprias por estabelecimento | Investigação preservada como documentação histórica, sem oferta desse modelo em produção. |

### Estado atual da Fase 0

- A aplicação PetMi Recebe já foi criada no Mercado Pago Developers.
- Produto selecionado: Checkout Pro.
- API selecionada: Orders.
- Nenhuma configuração adicional de OAuth ou webhook foi realizada.
- Nenhuma credencial foi adicionada ao laboratório.
- Nenhum túnel HTTPS foi instalado ou configurado.
- Nenhuma cobrança foi realizada.

### Proposta histórica de credenciais próprias

Cada estabelecimento:

- possui sua própria conta Mercado Pago;
- cria sua própria aplicação no Mercado Pago Developers;
- configura Checkout Pro com a API de Orders;
- cadastra no PetMi Recebe as credenciais necessárias;
- configura as notificações de pagamento conforme o guia disponibilizado pelo PetMi.

O dinheiro é recebido diretamente na conta do estabelecimento, sem intermediação financeira ou comissão da Ladybug Labs.

A aplicação **PetMi Recebe** já criada representa, nos testes, a aplicação própria de um estabelecimento.

### Viabilidade técnica e contratual

Tecnicamente, a documentação de criação de order do Checkout Pro usa o Access Token da aplicação, e a resposta traz `user_id` do vendedor e `integration_data.application_id`. `GET /users/me` permite identificar a conta autenticada pela credencial.

Contratualmente, as fontes não trazem autorização expressa para um SaaS armazenar e usar continuamente o Access Token da aplicação de cada estabelecimento. Também não foi localizada proibição que cite esse modelo específico.

| Fonte | Evidência |
|---|---|
| [Termos e Condições para Desenvolvedores](https://www.mercadopago.com.br/developers/pt/docs/resources/legal/terms-and-conditions), cláusula 1.3 | Inclui entre as Chaves de Acesso “aquelas compartilhadas por terceiros aos fins de realizar desenvolvimentos para essas contas”. |
| Termos, cláusula 1.5 | Desenvolvedores utilizam ferramentas do Mercado Pago “em software próprio ou de terceiros”. |
| Termos, cláusula 2.2 | Desenvolvedores devem manter as chaves sob sigilo e são responsáveis pelo uso delas. |
| Termos, cláusula 7.1 | Veda acesso ou uso da API “de qualquer forma que não seja expressamente permitida”. |
| Termos, cláusula 7.2, item A | Veda “Comercializar ou sublicenciar a API para o uso de e por terceiros” e criar aplicativo que funcione substancialmente da mesma forma que a API e oferecê-lo a terceiros. |
| Termos, cláusula 14 | Inclui as Chaves de Acesso entre as informações confidenciais. |
| [Credenciais](https://www.mercadopago.com.br/developers/pt/docs/your-integrations/credentials) | Access Token: “Nunca deve ser compartilhada nem exposta no frontend.” A mesma página permite compartilhar credenciais com outra pessoa que ajude na integração, pelo painel. |
| [Mantenha suas credenciais seguras](https://www.mercadopago.com.br/developers/pt/docs/yampi/best-practices/credentials-best-practices/secure-credentials) | Recomenda remover permissões de compartilhamento quando a integração terminar. Seção “Utilize o OAuth para gerenciar credenciais de terceiros”. |
| [Introdução ao OAuth](https://www.mercadopago.com.br/developers/pt/docs/security/oauth/introduction) | Authorization code “deve ser usado quando se for usar as credenciais para acessar um recurso em nome de terceiros”. |
| [PrestaShop — testar pagamentos](https://www.mercadopago.com.br/developers/pt/docs/prestashop/sales-processing/integration-test) | Orienta inserir no módulo `access_token` e `public_key` da conta do vendedor. Refere-se a módulo instalado na loja. |

A decisão definitiva adotou o OAuth centralizado com PKCE. A análise histórica completa está em [VIABILIDADE_CREDENCIAIS_PROPRIAS.md](../../experiments/mercadopago-recebe-poc/docs/VIABILIDADE_CREDENCIAIS_PROPRIAS.md).

### Itens do fluxo principal

O OAuth centralizado, PKCE, authorization code, refresh token, callback OAuth, gerenciamento e revogação de autorizações e o endereço HTTPS do laboratório fazem parte do fluxo do MVP.

O código em `experiments/mercadopago-recebe-poc/src/oauth.ts`, os comandos `oauth:*`, o callback local, os spikes OA1 a OA8 e a seção 3 deste discovery pertencem ao fluxo principal.

### Escopo obrigatório preservado

- arquitetura multiprovedor;
- bloqueios financeiros entre provedores e canais;
- painel unificado de cobrança;
- Checkout Pro via Orders;
- conciliação financeira;
- webhooks;
- taxas efetivas;
- estornos;
- idempotência;
- segurança e isolamento entre estabelecimentos.

### Laboratório

O laboratório usa como credencial das chamadas o token OAuth de teste salvo depois da autorização da conta de teste vendedora. O Access Token da aplicação, associado ao modelo histórico de credenciais próprias, não é usado. O comando com `--credenciais-proprias` é recusado.

Proteções:

- leitura exclusiva do `.env` do laboratório e recusa das variáveis do billing;
- exigência de `HUB_RECEBE_MP_POC_AMBIENTE=teste` e de liberação da execução;
- troca e renovação OAuth com `test_token=true`;
- `live_mode=true` descarta o token OAuth antes de qualquer uso. Se a resposta omitir `live_mode`, a consulta de identidade pode usar o token somente em memória quando a troca enviou `test_token=true` e o `access_token` começa com `TEST-`. O token só é salvo depois da confirmação da identidade e do ambiente;
- antes de salvar o token, `GET /users/me` precisa identificar conta de teste do site MLB, com a tag `test_user` ou apelido iniciado por `TESTUSER`, igual ao User ID esperado e ao `user_id` do token;
- antes de cada consulta ou operação autenticada, inclusive criação, cancelamento e reembolso, a verificação de `GET /users/me` é repetida;
- token salvo sem confirmação de conta de teste é recusado;
- bloqueio da credencial que indicar produção ou conta que não seja de teste;
- URL de autorização sempre com PKCE S256 e escopos `offline_access read write`;
- troca do código com exigência do `code_verifier`;
- URL de redirecionamento restrita a HTTPS, caminho `/oauth/callback` e endereço isolado do laboratório, recusando Railway, `petmi.app` e Vercel;
- código de autorização não impresso no terminal do callback;
- notificação de webhook com `live_mode=true` ou com `application_id` de outra aplicação recusada;
- limite de valor e bloqueio de `marketplace_fee`;
- bloqueio de endpoints de assinatura.

A verificação de `live_mode` depois de uma operação financeira não é suficiente como proteção preventiva. Por isso, as confirmações de token de teste e de conta de teste ocorrem antes de salvar o token e antes de enviar operações.

O webhook local aceita somente assinatura válida. A simulação usa `webhook:simular` e envia o payload apenas para `127.0.0.1`.

Resultado da simulação local, com segredos fictícios:

| Envio | Resultado |
|---|---|
| Assinatura válida da aplicação principal | HTTP 200 |
| Assinatura inválida | HTTP 401 |
| Assinatura da segunda aplicação no endpoint da primeira | HTTP 401 |
| Assinatura da segunda aplicação no próprio endpoint | HTTP 200 |

Testes do laboratório após o retorno ao OAuth: 25 aprovados. Verificação de tipos aprovada. Nenhuma chamada à API do Mercado Pago foi feita.

### Túnel HTTPS

O callback OAuth e a entrega externa de webhooks precisam de endereço HTTPS. A solução recomendada é o **ngrok gratuito**, com o domínio de desenvolvimento estático atribuído à conta.

| Alternativa | Avaliação |
|---|---|
| ngrok gratuito | Recomendado. Domínio de desenvolvimento estável, sem custo e sem serviço remoto novo. O aviso exibido ao navegador pode ser dispensado clicando em **Visit** antes da autorização. |
| Cloudflare Quick Tunnel | Gratuito e sem conta, mas o endereço muda a cada início e obrigaria a atualizar a URL de redirecionamento. |
| Cloudflare Tunnel nomeado | Endereço estável, mas exige conta e domínio com DNS na Cloudflare. O domínio `petmi.app` usa DNS da GoDaddy. |
| Serviço isolado no Railway | Exigiria criar serviço remoto, publicar o laboratório e manter tokens fora do computador. Pode consumir recursos e aproximar o laboratório do projeto da API de staging. Não recomendado e não criado. |

ngrok e cloudflared não estão instalados. Nenhum serviço remoto foi criado. Detalhes em [TUNEL_HTTPS.md](../../experiments/mercadopago-recebe-poc/docs/TUNEL_HTTPS.md).

### Configuração histórica no Hub com credenciais próprias

O plano histórico está em [CONFIGURACAO_HUB_CREDENCIAIS.md](../../experiments/mercadopago-recebe-poc/docs/CONFIGURACAO_HUB_CREDENCIAIS.md). Ele não será oferecido em produção. A conexão do MVP usa os tokens OAuth descritos na seção 3.

| Tema | Proposta |
|---|---|
| Credenciais necessárias | Access Token e assinatura secreta dos webhooks da aplicação do estabelecimento. Número da aplicação para conferência. User ID obtido por `GET /users/me`. |
| Não necessários no MVP | Public Key, Client ID e Client Secret. |
| Identidade | `GET /users/me`, confirmação pelo administrador, comparação com `user_id` da order e `collector_id` do pagamento. |
| Armazenamento | AES-256-GCM do Recebe, AAD com clínica, provedor `mercadopago`, versão e finalidade. Access Token e segredo de webhook no mesmo conteúdo cifrado. |
| Rotação | Nova versão de configuração. Credencial anterior retida para cobranças abertas enquanto continuar válida. |
| Webhook por estabelecimento | URL com identificador aleatório da configuração. Assinatura validada com o segredo dessa configuração. |
| Identificação nas notificações | Identificador da URL, assinatura, `user_id`, `application_id` e consulta autenticada do recurso com a credencial do mesmo estabelecimento. |
| Uso cruzado | Credencial vinculada à clínica e à versão; mesma conta não ativa em dois estabelecimentos sem decisão; sem fallback para billing. |
| Credencial inválida | Configuração em erro, novas cobranças bloqueadas, cobranças abertas mantidas em bloqueio e conciliação pendente. |
| Troca com cobranças abertas | Mesma conta: continuar conciliação. Outra conta: impedir a troca até resolver cobranças abertas. |
| Migração futura para OAuth | Origem da credencial registrada por versão, mantendo a conta recebedora. |

### Estimativa histórica da comparação

| Etapa | Com OAuth | Com credenciais próprias |
|---|---|---|
| Laboratório | 3 a 5 dias | 2 a 4 dias |
| Generalização do Recebe | 3 a 5 dias | 3 a 5 dias |
| Conexão da conta | OAuth: 3 a 5 dias | Credenciais próprias: 3 a 4 dias |
| Checkout | 4 a 5 dias | 4 a 5 dias |
| Conciliação | 3 a 4 dias | 3 a 5 dias |
| Taxas efetivas | 2 a 3 dias | 2 a 3 dias |
| Estornos | 2 a 3 dias | 2 a 3 dias |
| Homologação | 3 a 4 dias | 3 a 4 dias |
| **Total** | **23 a 34 dias** | **22 a 33 dias** |

A conciliação pode exigir mais trabalho porque cada aplicação de estabelecimento tem sua própria assinatura de webhook.

## Veredito

A integração é viável dentro do pipeline atual do Recebe: `intent → transação do provedor → alocação via hub_post_payment`. As tabelas já têm coluna `provider`, e a configuração já é única por clínica e provedor. O maior trabalho está em retirar o acoplamento fixo à InfinitePay, conectar a conta do estabelecimento por OAuth e generalizar os bloqueios financeiros para qualquer combinação de provedores.

A aplicação **PetMi Recebe** foi criada no Mercado Pago Developers com Checkout Pro, API de Orders e ambiente de teste. Durante a criação, a API de Preferences apresentou o aviso: “Esta API será descontinuada em breve”. Por isso, **Orders é a API prioritária**, e Preferences não será a base da implementação definitiva.

A referência oficial do Checkout Pro recomenda a API de Orders para novas integrações e classifica Preferences como fluxo legado. A mesma página informa que a API de Preferences continuará sendo suportada e que novas funcionalidades estarão disponíveis apenas em Orders.

A compatibilidade de Orders com o token OAuth do estabelecimento, o recebimento direto e a ausência de comissão ainda precisam ser comprovados pelos spikes. O comportamento de Orders quando o tutor não tem e-mail também precisa ser observado, porque a documentação informa que `payer.email` é obrigatório. Essa limitação não autoriza exigir e-mail no cadastro do tutor nem usar e-mail fictício, e não torna Preferences a base da implementação.

Point físico fica para etapa posterior. Point Tap não entra no plano enquanto não houver documentação técnica de desenvolvedor e validação da iniciação de cobrança.

## Decisões aprovadas de produto

| Decisão | Situação |
|---|---|
| Posição no produto | Aprovado: Mercado Pago é o segundo provedor do PetMi Recebe, dentro do mesmo add-on `recebe`. |
| Conta recebedora | Decisão definitiva: cada estabelecimento conecta a própria conta Mercado Pago por OAuth centralizado com PKCE. |
| Destino do dinheiro | Aprovado: o pagamento do tutor vai diretamente para a conta do estabelecimento. |
| Comissão Ladybug Labs | Aprovado: nenhuma comissão sobre as transações no MVP. `marketplace_fee` não é enviado; o spike CP14 confere ausência de comissão. |
| Aplicação Mercado Pago | Aprovado: aplicação PetMi Recebe, independente da aplicação usada pelo billing SaaS, com credenciais e segredo de webhook próprios. Os estabelecimentos autorizam essa aplicação central por OAuth. |
| Interface | Aprovado: reutilizar o painel unificado **Cobrar — Comanda**. |
| Vários provedores | Aprovado: suporte a múltiplos provedores e provedor preferencial. |
| Bloqueios financeiros | Aprovado: generalizar os bloqueios para todos os provedores e canais. |
| Prioridade do MVP | Checkout Pro, conciliação, taxas efetivas e estornos. |
| Point físico | Aprovado: etapa posterior. |
| Point Tap | Aprovado: fora do escopo atual. |
| Branch e base | Aprovado: `feat/hub-recebe-mercadopago`, baseada no SHA `d243841d9ab67ae5881f898256cb2a2fd1c0fc51`. |
| API do Checkout Pro | Orders é a API do Checkout Pro. A aplicação criada usa a API de Orders. Preferences fica apenas como referência histórica. |
| Aplicação criada | PetMi Recebe, com Checkout Pro, API de Orders e ambiente de teste. O painel disponibiliza configuração avançada de OAuth, URL de redirecionamento, PKCE e permissões de leitura, escrita e acesso offline. |

### Ressalvas da aprovação

- Orders é a API prioritária para os spikes e para a implementação definitiva.
- Preferences permanece apenas como referência histórica. Ela não será a base da implementação definitiva.
- Os spikes de Orders ainda precisam confirmar OAuth de terceiros, recebimento direto, ausência de comissão e o tratamento do tutor sem e-mail.
- Não exigir e-mail no cadastro do tutor apenas para atender uma limitação de integração, sem discutir essa decisão.
- Não utilizar e-mails fictícios como solução de produção.
- A generalização dos bloqueios financeiros é documentada nesta fase e não é implementada.
- Nesta etapa estão autorizados somente a branch, a documentação e o laboratório isolado.
- Não implementar a integração definitiva, não modificar `staging` ou `main`, não aplicar migrations remotas, não alterar flags e não interferir na homologação pendente do InfiniteTap.

## Fase 0 — Laboratório isolado

O laboratório fica em `experiments/mercadopago-recebe-poc/`. Ele testa as APIs do Mercado Pago sem depender do frontend, do banco de produção, do billing SaaS ou do pipeline financeiro do Recebe.

| Entrega | Local |
|---|---|
| Instruções para criar a aplicação no Mercado Pago Developers | `experiments/mercadopago-recebe-poc/docs/CONFIGURACAO_APLICACAO.md` |
| Preparação dos spikes | `experiments/mercadopago-recebe-poc/docs/PLANO_SPIKES.md` |
| Proposta de generalização dos bloqueios financeiros | `experiments/mercadopago-recebe-poc/docs/ARQUITETURA_FINANCEIRA.md` |
| Plano incremental e estimativas revisadas | `experiments/mercadopago-recebe-poc/docs/PLANO_INCREMENTAL.md` |
| Exemplo de configuração sem valores reais | `experiments/mercadopago-recebe-poc/.env.example` |
| Configuração da aplicação, OAuth e credenciais | `experiments/mercadopago-recebe-poc/docs/CONFIGURACAO_APLICACAO.md` |
| Endereço HTTPS do laboratório | `experiments/mercadopago-recebe-poc/docs/TUNEL_HTTPS.md` |
| Histórico: viabilidade das credenciais próprias | `experiments/mercadopago-recebe-poc/docs/VIABILIDADE_CREDENCIAIS_PROPRIAS.md` |
| Histórico: plano de configuração no Hub com credenciais próprias | `experiments/mercadopago-recebe-poc/docs/CONFIGURACAO_HUB_CREDENCIAIS.md` |

Em 22/12/2026, a conexão OAuth centralizada com PKCE e com a conta vendedora de teste `3818300685` foi validada. A renovação OAuth de teste também foi concluída. A criação de Order com o token OAuth de teste foi recusada com HTTP 401 e código `invalid_credentials`. A integração financeira ainda não está homologada. Os detalhes estão em [Resultados do laboratório em 22/12/2026](#resultados-do-laboratório-em-22122026) e em [PLANO_SPIKES.md](../../experiments/mercadopago-recebe-poc/docs/PLANO_SPIKES.md).

## 1. Auditoria do billing existente

### Client HTTP e SDK

- O billing chama a API por `fetch` em `backend/src/modules/hub/hubMercadoPago.ts`, com base `https://api.mercadopago.com`.
- Não há dependência do SDK `mercadopago` no `backend/package.json`.
- Operações existentes: criar, consultar e cancelar `/preapproval`; buscar e consultar `/authorized_payments`.
- O módulo atende assinatura recorrente da Ladybug Labs. Não cria Checkout Pro de pagamento avulso do tutor.
- `MercadoPagoApiError` guarda o status HTTP e classifica 4xx como rejeição definitiva.

### Credenciais

| Variável | Uso atual |
|---|---|
| `MERCADOPAGO_ACCESS_TOKEN` | Token da conta da plataforma para cobrança da assinatura SaaS. |
| `HUB_MP_PROVIDER_ENV` | Força `test` ou `prod`. Sem ela, prefixo `TEST-` indica teste. |
| `HUB_MP_HOMOLOG_PAYER_EMAIL` | Substitui o e-mail do pagador em teste, somente para clínica de homologação. |
| `MERCADOPAGO_WEBHOOK_SECRET` | Segredo da assinatura do webhook de billing. |
| `BACKEND_PUBLIC_URL` | Monta `notification_url` = `/api/public/mercadopago/webhook`. |
| `HUB_PLATFORM_BILLING_INBOX_POLL_MS` | Intervalo do poll da inbox SaaS. |
| `HUB_PLATFORM_BILLING_RECONCILE_MS` | Intervalo da conciliação independente. |

O token do billing é único e pertence à plataforma. Ele não pode autenticar cobranças do tutor em nome de um estabelecimento.

### Assinatura dos webhooks

- Rota: `POST /api/public/mercadopago/webhook`, montada por `backend/src/modules/hub/routes/publicMercadoPago.ts`.
- Handler: `postMercadoPagoWebhook` em `hubSubscriptionController.ts`.
- `isValidMercadoPagoSignature` valida `x-signature` no formato `ts=...,v1=...`.
- Manifesto: `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, HMAC-SHA256 em hexadecimal, comparação com `crypto.timingSafeEqual`.
- `data.id` alfanumérico é convertido para minúsculas, como pede a documentação de Orders.
- Sem `MERCADOPAGO_WEBHOOK_SECRET`, a rota responde 503. Assinatura inválida responde 401.
- A assinatura comprova origem pelo segredo da aplicação. Ela não separa, sozinha, um evento de assinatura de um evento de pagamento do tutor se ambos vierem da mesma aplicação.

### Idempotência

- Inbox `hub_platform_billing_webhook_inbox`, migration 208, com `UNIQUE (provider, dedupe_key)`.
- A chave combina `mercadopago`, origem, tópico, `data.id` e `x-request-id`.
- Persistência antes do ACK HTTP.
- `hub_platform_billing_payments` tem unicidade por `mp_authorized_payment_id`, por `mp_payment_id` quando presente, e por período aplicado (`clinic_id`, `billing_period_key`).
- Migration 207 guarda intents de checkout da assinatura, distintos de `hub_payment_intents`.
- A migration 208 declara que a inbox SaaS não deve se misturar com `hub_payment_webhook_inbox` do Recebe.

### Erros e retries

- A inbox SaaS tem estados `received`, `processing`, `processed`, `failed`, `dead` e `quarantine`.
- Lease com `leased_until` e `lease_owner`.
- Backoff exponencial: `min(3600, 15 * 2^(tentativas - 1))` segundos, até `max_attempts` padrão 8.
- Eventos sem identificador ou sem vínculo esperado vão para `quarantine`.
- Há reprocessamento protegido por admin da plataforma ou `CRON_SECRET`.
- Conciliação independente por cron cobre eventos ausentes.
- As chamadas HTTP do client não definem timeout explícito nem repetição automática da requisição. A recuperação fica com inbox e conciliação.

### Logs e observabilidade

- Logs com prefixos `[hub-billing]`, `[hubSubscription]` e `[mercadopago]`.
- Eventos sanitizados em `hub_platform_billing_events.details_sanitized`.
- Quarentena e dead-letter registram erro.
- Os payloads da inbox guardam query e body recebidos. O Recebe precisa sanitizar qualquer payload que possa conter token.

### Separação entre ambientes

- `mercadoPagoProviderEnvFromToken` distingue `test`, `prod` e `unknown`.
- `hub_platform_billing_payments.provider_env` registra o ambiente.
- Em teste, a URL de checkout prefere `sandbox_init_point`.
- O comentário do `.env.example` pede para não misturar token de teste com produção.
- Bancos de staging e produção são separados conforme o runbook de staging.

### Componentes reutilizáveis e limite de reuso

| Componente | Reuso proposto |
|---|---|
| Algoritmo de `isValidMercadoPagoSignature` | Reutilizar a lógica pura de HMAC, extraindo-a para função compartilhada sem estado, se a implementação confirmar o mesmo formato. Cada aplicação usa seu próprio segredo. |
| Padrão de inbox durável, lease, backoff e quarentena | Reutilizar o desenho na inbox do Recebe. Manter tabelas separadas. |
| Classificação de erro HTTP 4xx/5xx | Reutilizar a ideia de distinguir rejeição definitiva e resultado incerto. |
| Conciliação periódica independente do webhook | Reutilizar o padrão para cobranças abertas do Recebe. |
| Client de `/preapproval` e `/authorized_payments` | Não usar no Recebe. Pertence à assinatura recorrente. |
| `MERCADOPAGO_ACCESS_TOKEN` | Não usar no Recebe. |
| Rota `/api/public/mercadopago/webhook` e inbox SaaS | Não receber eventos do Recebe. |
| Tabelas `hub_platform_*` | Não gravar pagamentos dos tutores. |

### Isolamento entre assinaturas SaaS e pagamentos dos tutores

1. Criar aplicação Mercado Pago própria para o PetMi Recebe, com `client_id`, `client_secret` e segredo de webhook separados.
2. Criar rota pública própria, por exemplo `POST /api/public/recebe/mercadopago/webhook`.
3. Gravar esses eventos somente em `hub_payment_webhook_inbox`.
4. Conferir `application_id` da notificação contra o identificador da aplicação do Recebe. Evento de outra aplicação é ignorado e registrado sem efeito financeiro.
5. Resolver a clínica pelo `user_id` da conta conectada e pelo recurso consultado com o token OAuth dessa conta. Nunca consultar com o token do billing.
6. Proibir fallback para `MERCADOPAGO_ACCESS_TOKEN` quando a conexão do estabelecimento estiver ausente, expirada ou revogada.
7. Manter prefixos de `external_reference` distintos. O billing usa referência do checkout de assinatura. O Recebe deve usar o identificador do intent com prefixo próprio, por exemplo `recebe_<intent_id>`.
8. Se um evento de pagamento do tutor chegar à rota do billing, o processador SaaS deve ignorá-lo sem alterar assinatura. O inverso também vale. Essa proteção precisa de teste.
9. Credenciais OAuth dos estabelecimentos ficam cifradas nas tabelas do Recebe, com chave de criptografia do Recebe.

## 2. Auditoria do PetMi Recebe

### Tabelas e restrições

| Objeto | Acoplamento atual |
|---|---|
| `hub_tutor_payment_provider_configs` | `provider` aceita somente `infinitepay`. Único por `(clinic_id, provider)` no padrão da clínica e por `(clinic_id, unit_id, provider)` na unidade. A unicidade já permite uma linha por provedor. |
| `hub_tutor_payment_provider_config_versions` | Versões de configuração, com `provider` sem restrição de valores. |
| `hub_tutor_payment_provider_secrets` | `purpose` aceita somente `api_key`. Um segredo por versão (`config_version_id` é chave primária). |
| `hub_payment_intents` | `provider` aceita somente `infinitepay`. `channel` aceita `checkout_link` e `infinite_tap`. Status inclui `completed` desde a migration 224. |
| `uniq_hub_payment_intents_open_source` | Um intent em `open`, `creating` ou `creation_unknown` por `(clinic_id, source_type, source_id)`, sem distinguir provedor. Já impede duas cobranças abertas na mesma origem. |
| `hub_payment_intent_allocations` | Snapshot dos recebíveis do intent. Neutro quanto ao provedor. |
| `hub_payment_provider_transactions` | `provider` aceita somente `infinitepay`. `order_nsu` e `transaction_nsu` obrigatórios. `slug` opcional desde a 223, obrigatório quando não há intent. `capture_method`: `pix`, `credit_card`, `debit_card`. `provider_status`: `paid`, `refund_reported`. Único por `(clinic_id, provider, transaction_nsu)`. Sem colunas de taxa, líquido, aprovação ou liberação. |
| `hub_payment_webhook_inbox` | `provider` aceita somente `infinitepay`. Origens incluem webhook, redirect, verificação manual, reprocessamento e sinais do Tap. |
| `hub_payment_intent_events` | Linha do tempo. Neutra. |
| `hub_payment_exceptions` | Pendências e resolução. Neutra, com tipos ligados a NSU e Tap. |
| `hub_payment_tap_handoffs` | Específica do InfiniteTap. |
| `clinic_hub_addon_entitlements` | Grant do add-on `recebe`, independente do provedor. |
| `hub_payments.payment_transaction_id` | Liga o lançamento do ledger à transação externa do Recebe. |
| `hub_clinic_settings.card_machine_fees` | Taxas configuradas da clínica por faixa de parcelas, para crédito e débito. |
| `hub_payments.card_fee_rate_percent`, `card_fee_amount`, `net_amount` | Snapshot estimado da taxa configurada. |

### Serviços e código acoplados à InfinitePay

| Arquivo | Acoplamento |
|---|---|
| `recebe/providers/types.ts` | `TutorPaymentProviderId = 'infinitepay'`. Entrada de criação exige `handle` e `apiKey`. `paymentCheck` exige `slug`. Método de captura limitado a `pix` e `credit_card`. |
| `recebe/providers/infinitePayProvider.ts` | `getTutorPaymentProvider` aceita somente `infinitepay`. |
| `recebe/recebeSecrets.ts` | `encryptApiKey` exige prefixo `inchk_`. Máscara fixa `inchk_…`. |
| `recebe/recebeConfigService.ts` | Funções `getClinicInfinitePayConfig` e `upsertInfinitePayConfig`. Configuração pública centrada em `handle`, `infinite_tap_enabled` e `doc_number`. |
| `recebe/recebeController.ts` | Status lê somente a configuração InfinitePay. Rota `PUT /recebe/provider/infinitepay`. Webhook e redirect públicos da InfinitePay. Verificação manual exige `order_nsu`, `transaction_nsu` e `slug`. |
| `recebe/recebeIntentService.ts` | Cria intent com `provider: 'infinitepay'`, exige configuração InfinitePay, monta webhook `/api/public/recebe/infinitepay/webhook`, mínimo de R$ 1,00 atribuído à InfinitePay. Recuperação de `creation_unknown` reenvia payload InfinitePay. |
| `recebe/recebeInbox.ts` | Enfileira como `infinitepay`. Confirmação exige `order_nsu`, `transaction_nsu` e `slug` e chama `payment_check`. Eventos `settled` e `refunded` localizam transação por NSU sem filtrar provedor. |
| `recebe/recebeAllocateService.ts` | Nota fixa `Petmi Recebe / InfinitePay`. |
| `hub_allocate_provider_transaction` | Nota padrão `Petmi Recebe / InfinitePay`. Taxas enviadas como nulas. Método vazio vira `pix` dentro da função SQL. |
| `recebe/recebeSourceOwnership.ts` | Mensagens citam o aplicativo InfinitePay. Bloqueios consultam intents e transações sem restringir provedor, o que ajuda a reutilização. |
| `recebe/resolvePublicCheckoutUrl.ts` | Comentário descreve URL InfinitePay. A regra em si só verifica URL e validade. |
| `hubComandasController.ts`, `hubChargeBundlesController.ts` | Página pública escolhe o intent `open` mais recente da origem, sem filtrar canal ou provedor. |
| `HubRecebeSettingsPage.tsx` | Tela de configuração inteira da InfinitePay. |
| `RecebePaymentSidePanel.tsx` | Painel unificado mostra “Provedor: InfinitePay · Petmi Recebe” e textos de link, aproximação e estorno da InfinitePay. |
| `RecebePaymentLinkPanel.tsx` | Textos de link e NSU da InfinitePay. |
| `hubComandaShareUtils.ts` | Mensagem de WhatsApp descreve checkout InfinitePay. |
| `HubComandaPublicView.tsx` | Comentário descreve checkout InfinitePay. O botão usa `payment_checkout_url`. |

### Configuração de provedores por estabelecimento

- Configuração padrão por clínica e override opcional por unidade já existem no schema.
- A leitura atual busca somente `provider = 'infinitepay'`.
- Não há campo de provedor preferencial.
- O status do add-on depende da configuração InfinitePay estar `ready`. Com dois provedores, o add-on deve ficar disponível quando pelo menos um provedor habilitado estiver pronto.
- Controles existentes permanecem: flag `HUB_RECEBE_ENABLED`, grant `clinic_hub_addon_entitlements`, permissões `hub.recebe.read`, `hub.recebe.create` e `hub.recebe.manage`.

### Armazenamento de credenciais

- AES-256-GCM com envelope, chave derivada de `HUB_TUTOR_PAYMENT_SECRETS_KEK`, identificada por `HUB_TUTOR_PAYMENT_SECRETS_KEK_ID`.
- AAD vincula versão criptográfica, clínica, provedor, versão da configuração e finalidade.
- RLS habilitado nas tabelas do Recebe. O comentário da tabela de segredos restringe o acesso ao backend.
- A validação do prefixo InfinitePay impede gravar tokens do Mercado Pago pela função atual.
- Um único segredo por versão não comporta access token e refresh token separados, a menos que sejam gravados juntos em um único conteúdo cifrado. A proposta é ampliar `purpose`.
- Rotação de KEK com várias chaves está adiada no código atual.

### Intents e transações do provedor

- O intent guarda valor, validade, fingerprint, payload enviado, URL, slug e versão da configuração.
- `order_nsu` é o UUID do intent e é único por clínica.
- Criação incerta (`creation_unknown`) é recuperada com o mesmo payload.
- O link pago não muda o status do intent para `completed`. A situação do pagamento vem da transação do provedor (`resolveRecebeIntentPaymentState`). Somente o Tap confirmado usa `completed`.
- A transação separa `amount_cents` e `paid_amount_cents`.
- `provider_settled_at` registra o evento `settled` da InfinitePay.

### Inbox de webhooks

- Persistência antes do ACK.
- Dedupe por provedor e chave calculada com origem, evento, `order_nsu`, `transaction_nsu` e `slug`.
- Webhook InfinitePay não tem assinatura, então toda confirmação passa por `payment_check`.
- Poll interno a cada 15 segundos quando `HUB_RECEBE_ENABLED=true`.
- Retry com backoff e limite de tentativas.
- Sinais do Tap são registrados e não liquidam.
- A busca de intent por `order_nsu` não filtra clínica nem provedor. A unicidade de `order_nsu` é por clínica. Com outro provedor, a correlação deve incluir clínica e provedor, ou usar identificador globalmente único.

### Alocação financeira

- `hub_allocate_provider_transaction` aloca o valor bruto `amount_cents` nos recebíveis do snapshot, via `hub_post_payment`.
- Idempotência por transação e recebível.
- Lock consultivo por transação e locks de comanda e recebíveis.
- Taxa e líquido do ledger ficam nulos na alocação do Recebe.
- Resultado pode ser `allocated`, `partially_allocated` ou `needs_review`.
- Métodos aceitos pela função: `pix`, `credit_card`, `debit_card`, `payment_link`.
- O ledger aceita também `cash`, `transfer` e `customer_credit`.
- Saldo em conta Mercado Pago e boleto não têm método próprio no ledger. Precisam de mapeamento aprovado ou de revisão, sem cair em Pix.

### Pendências e estornos

- Divergência de valor, pagamento em link substituído, falha de alocação, alocação parcial e estorno externo abrem `hub_payment_exceptions`.
- Estorno externo marca `provider_status = 'refund_reported'` e abre pendência `external_refund`.
- Estorno externo não pode ser resolvido por nova alocação.
- `hub_reverse_payment_transaction` estorna no ledger os pagamentos ligados a uma transação externa, de forma idempotente, somente no modo integral.
- O InfiniteTap registra estorno feito no aplicativo por ação manual.
- O Hub não chama estorno no provedor InfinitePay.
- Estorno parcial não tem representação própria no status da transação.

### Painel unificado

- `ComandaCheckoutDrawer.tsx` apresenta o diálogo **Cobrar — Comanda** e incorpora `RecebePaymentSidePanel`.
- O mesmo painel aparece em `RecebePendingRecovery.tsx` e em `HubChargeBundleReadyToSendPage.tsx`.
- O painel reúne baixa manual, link ao tutor e aproximação InfiniteTap.
- A preparação dos recebíveis da comanda antes do link ou do QR está em `recebeComandaBillingService.ts`.

### Página pública da comanda e cobranças em lote

- `GET` público da comanda e do lote devolve `payment_checkout_url` do intent aberto mais recente.
- `HubComandaPublicView` mostra “Pagar agora” quando há URL e saldo.
- Lote usa `source_type = 'charge_bundle'`.
- A consulta pública não exclui intent de canal `infinite_tap`. Um intent Tap aberto sem URL não gera botão, mas pode esconder um link anterior se for o mais recente. Com vários provedores, a seleção deve considerar somente link de checkout válido e a regra de provedor definida para a cobrança.

### Bloqueios de concorrência das migrations 224, 225 e 226

**224 — `hub_recebe_tap_intent_completed.sql`**

- Adiciona o status `completed` ao intent.
- O comentário associa `completed` ao InfiniteTap confirmado e alocado.

**225 — `hub_recebe_tap_concurrency_guards.sql`**

- Locks consultivos ordenados por origem e por recebível.
- `hub_recebe_intent_receivables` encontra recebíveis por alocação, snapshot, comanda ou lote. Isso cobre recebível compartilhado entre comanda e lote.
- `hub_recebe_intent_block_reason` bloqueia nova cobrança quando há pagamento sem alocação concluída, em revisão, estorno externo sem tratamento, ou Tap usado sem pagamento confirmado.
- O trigger de inserção e reativação de intent recusa nova cobrança quando o recebível está quitado ou encerrado, ou quando outro intent ligado aos mesmos recebíveis tem bloqueio.
- Cobrança em andamento em **outra origem** que compartilha recebível só é bloqueada quando um dos intents é `infinite_tap`:

```text
v_other.channel = 'infinite_tap' OR NEW.channel = 'infinite_tap'
```

- A baixa manual é bloqueada por cobrança Tap aberta e pelos bloqueios de pagamento não resolvido. Link aberto continua podendo ser substituído pela baixa da comanda.
- A alocação é bloqueada por estorno externo, divergência aberta ou colisão de NSU.

**226 — `hub_recebe_tap_function_privileges.sql`**

- Revoga execução das oito funções da 225 para `PUBLIC`, `anon` e `authenticated`.
- Concede execução somente a `service_role`.

**Lacuna para múltiplos provedores**

- Na mesma origem, o índice único já impede dois intents abertos, qualquer que seja o provedor.
- Entre comanda e lote que compartilham recebível, dois links abertos — um InfinitePay e outro Mercado Pago — não são bloqueados pelo trigger da 225, porque nenhum deles é `infinite_tap`.
- O status `completed` não participa do índice de intents abertos. Isso é adequado depois da alocação, mas a transação correspondente continua protegida pelos bloqueios de pagamento não alocado.
- As funções citam Tap no nome, mas parte das regras já é independente de provedor. A generalização deve preservar o comportamento do InfiniteTap em homologação.

### Menor conjunto de mudanças para múltiplos provedores

1. Ampliar os `CHECK` de `provider` para aceitar `mercadopago` em configurações, intents, transações e inbox.
2. Ampliar `purpose` dos segredos para tokens OAuth, ou guardar o par de tokens cifrado com finalidade própria.
3. Guardar identificadores do Mercado Pago: id da order ou preferência, id do pagamento e `user_id` da conta recebedora. Usar as colunas existentes quando couber, sem fingir slug da InfinitePay.
4. Criar seleção de provedor por interface e factory, mantendo `InfinitePayProvider` intacto no comportamento.
5. Separar a confirmação por provedor dentro do processamento da inbox. A confirmação Mercado Pago consulta o recurso autenticado com o token da conta do estabelecimento.
6. Guardar o provedor preferencial por clínica, com override por unidade se aprovado.
7. Generalizar o bloqueio entre origens que compartilham recebível para links abertos de qualquer provedor e canal.
8. Exibir o provedor real no painel, na configuração e nas mensagens.
9. Manter o add-on, as permissões, as alocações, as pendências e o ledger existentes.

Não é necessário novo domínio financeiro nem novo add-on.

## 3. OAuth

OAuth centralizado com PKCE é o fluxo definitivo do MVP. A URL de autorização do laboratório envia `code_challenge`, `code_challenge_method=S256` e `scope=offline_access read write`. A troca envia `test_token=true` para solicitar credencial de teste.

### Fluxo

Fluxo documentado: authorization code.

1. Usuário autorizado do estabelecimento, com `hub.recebe.manage`, inicia a conexão no Hub.
2. O backend cria `state` aleatório de uso único e redireciona para `https://auth.mercadopago.com.br/authorization`, com `client_id` da aplicação do Recebe, `response_type=code`, `platform_id=mp`, `redirect_uri`, `state` e `scope` com `offline_access`.
3. O Mercado Pago retorna `code` na URL de redirecionamento. O código vale 10 minutos e é de uso único.
4. O backend troca o código em `POST https://api.mercadopago.com/oauth/token`, com `grant_type=authorization_code`, credenciais da aplicação do Recebe e a mesma `redirect_uri`.
5. A resposta documentada inclui `access_token`, `refresh_token`, `public_key`, `live_mode`, `user_id`, `expires_in` e `scope`.
6. O access token vale 180 dias. `offline_access` é necessário para receber refresh token.

### State

- Gerado no servidor com aleatoriedade criptográfica.
- Guardado somente como hash, em tabela durável.
- Vinculado a clínica, unidade quando houver, usuário que iniciou, aplicação, ambiente e prazo curto.
- Consumido uma única vez por atualização condicional.
- Recusado se expirado, já usado, de outro usuário ou de outro ambiente.
- O callback valida a sessão do usuário autorizado ou exige retorno autenticado antes de concluir o vínculo.
- `state` não carrega segredo nem dado pessoal.

### PKCE

- A documentação de OAuth descreve PKCE como opcional e recomendado.
- A opção é habilitada na edição da aplicação. Com ela ativa, o Mercado Pago exige `code_challenge` e o método.
- Proposta: habilitar PKCE com `S256`.
- O `code_verifier` fica no servidor, cifrado ou associado ao state, e é enviado somente na troca do código.
- O spike confirma que PKCE funciona com a aplicação configurada para OAuth de terceiros.

### Armazenamento criptografado

- Cifrar access token e refresh token com o mecanismo AES-256-GCM do Recebe.
- AAD inclui clínica, provedor `mercadopago`, conexão e finalidade (`oauth_access_token`, `oauth_refresh_token`).
- Guardar `user_id`, `live_mode`, escopos, expiração, data da conexão e status.
- A interface mostra somente identificação da conta, como apelido e final do identificador.
- Tokens nunca aparecem em resposta de API, URL, armazenamento do navegador ou log.

### Renovação automática e concorrência

- Renovar antes do vencimento e quando a API responder que o token expirou.
- A referência de `/oauth/token` informa que o refresh token só pode ser usado uma vez. A renovação devolve novo access token e novo refresh token.
- Duas renovações simultâneas podem invalidar a conexão.
- Proteção proposta: lock por conexão, por exemplo lock consultivo ou linha com lease, leitura do token atual dentro do lock, chamada de renovação e gravação atômica dos dois tokens novos.
- A2.1: o lease é adquirido antes de escolher a versão usada na renovação; a configuração é relida depois do lease; a persistência ocorre numa RPC transacional com blobs já cifrados; evento antigo de `application.deauthorized` não invalida conexão mais recente.
- Quem chegar depois usa os tokens já renovados.
- Falha definitiva de renovação marca a conexão como `reauthorization_required` e impede novas cobranças. Cobranças já criadas continuam em conciliação e pendência, sem usar token da plataforma.
- Intents antigos apontam para uma versão de configuração. O token usado na consulta deve ser o token vigente da mesma conta recebedora, identificado pelo `user_id` gravado no intent. Token antigo copiado em versão histórica pode estar inválido após renovação.

### Revogação, desconexão e reconexão

- A documentação informa que revogar a autorização apaga tokens e concessões associados. Troca de senha e outras ações de segurança também podem invalidar tokens.
- O tópico de webhook `mp-connect` notifica `application.authorized` e `application.deauthorized`, com `user_id` e `application_id`.
- Desconexão pelo Hub: marcar a conexão como desconectada, impedir novas cobranças e apagar ou invalidar os tokens armazenados. Confirmar no spike se existe chamada de revogação iniciada pela aplicação.
- Desconexão não apaga intents, transações nem histórico.
- Cobranças abertas de conexão desconectada ficam visíveis para conciliação manual e bloqueiam concorrência até resolução.
- Reconexão cria nova versão e exige confirmação da conta. Se o `user_id` mudar, mostrar aviso e impedir que cobranças da conta anterior sejam consultadas com a conta nova.
- Uma mesma conta Mercado Pago conectada a dois estabelecimentos diferentes precisa de regra aprovada. Proposta: recusar ou exigir confirmação explícita, para evitar atribuição cruzada de webhooks pelo `user_id`.

### Identificação da conta recebedora

- `user_id` retornado no OAuth corresponde ao recebedor.
- `GET /users/me` com o token OAuth retorna `id`, `nickname`, `site_id`, `country_id` e identificação cadastral, conforme os SDKs oficiais.
- Validar `site_id = MLB` e país Brasil.
- Comparar `user_id` da order ou do pagamento com a conta vinculada ao intent.
- Comparar `live_mode` com o ambiente esperado.
- Mostrar ao administrador a conta conectada antes de ativar cobranças.

### Isolamento entre estabelecimentos e ambientes

- Toda leitura de token filtra clínica e conexão.
- Webhook localiza a conexão por `user_id` e aplicação.
- Staging usa credenciais e contas de teste. Produção usa credenciais de produção.
- Conexão com `live_mode` incompatível com o ambiente é recusada.
- Redirect URI estática e distinta por ambiente.

### Proteção de credenciais em logs

- Não registrar headers `Authorization`, corpo da troca de token, `code`, `code_verifier`, access token ou refresh token.
- Sanitizar mensagens de erro do provedor antes de gravar em `last_error`.
- Payload da inbox guarda somente campos necessários e remove dados sensíveis.
- Eventos de auditoria registram conexão, desconexão, renovação e falha, sem tokens.

### Separação das secrets do billing

| Billing SaaS | PetMi Recebe + Mercado Pago |
|---|---|
| `MERCADOPAGO_ACCESS_TOKEN` | Tokens OAuth de cada estabelecimento, cifrados no banco |
| `MERCADOPAGO_WEBHOOK_SECRET` | `HUB_RECEBE_MP_WEBHOOK_SECRET` |
| Aplicação de assinaturas | `HUB_RECEBE_MP_CLIENT_ID` e `HUB_RECEBE_MP_CLIENT_SECRET` |
| `/api/public/mercadopago/webhook` | `/api/public/recebe/mercadopago/webhook` |
| `hub_platform_billing_webhook_inbox` | `hub_payment_webhook_inbox` |

Nomes das novas variáveis são propostas.

## 4. Checkout Pro

### Caminho A — API de Orders

Documentação: [Criar e configurar uma order de pagamento](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/create-order) e [referência de criação](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-pro/create-order/post).

- `POST /v1/orders`, com `type = online` e `processing_mode = manual`.
- Header `X-Idempotency-Key` obrigatório na prática recomendada.
- Resposta traz `id` da order e `checkout_url`.
- `external_reference` obrigatório.
- `expiration_time` em duração ISO 8601. Sem o campo, o padrão documentado é 24 horas em produção e 1 hora em sandbox para orders em `created`. Orders em outros status permanecem disponíveis por 1 ano.
- `payer.email` é obrigatório em todas as orders de Checkout Pro.
- `marketplace_fee` existe e é descrito como valor creditado à conta do marketplace.
- A resposta inclui `user_id` do vendedor e `integration_data.application_id`.
- Consulta: `GET /v1/orders/{id}`.
- Cancelamento: `POST /v1/orders/{id}/cancel`, somente com status `created` ou `action_required`.
- Reembolso: `POST /v1/orders/{id}/refund`, total ou parcial, em até 180 dias após a aprovação, com saldo suficiente na conta.
- A consulta da order inclui pagamentos, meio, parcelas, reembolsos em `transactions.refunds` e chargebacks em `transactions.chargebacks`.
- A visão geral informa que o comprador pode pagar com conta Mercado Pago ou como convidado.

**Compatibilidade com OAuth de terceiros:** a referência inclui `marketplace_fee`, o que indica uso por marketplace. A página de criação exemplifica o access token da aplicação. A documentação de Split Payments 1:1 diz que a solução se integra a Checkout Pro, Checkout Transparente e Checkout Bricks e exige o access token de cada vendedor obtido por OAuth. O exemplo de Checkout Pro nessa documentação usa preferências. Um guia de integração do repositório `mercadopago/mercadopago-claude-marketplace` afirma que a documentação de Split Payments descreve preferências e orienta não aplicar o contrato de Orders ao marketplace. Esse guia não é documentação oficial, mas reforça a necessidade de prova.

**Conclusão:** Orders é a API prioritária e a API selecionada na aplicação PetMi Recebe. Tem vantagens de idempotência, cancelamento, reembolso e ciclo unificado. A compatibilidade com token OAuth do estabelecimento e a ausência de comissão precisam ser comprovadas em ambiente de teste.

### Caminho B — API clássica de Preferences

Documentação: [Create preference](https://www.mercadopago.com.ar/developers/en/reference/online-payments/checkout-pro-preferences/create-preference/post) e [Split Payments](https://www.mercadopago.com.br/developers/en/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace).

- `POST /checkout/preferences`, resposta com `id`, `init_point` e `sandbox_init_point`.
- A documentação de marketplace orienta usar o access token do vendedor e informar `marketplace_fee` na preferência.
- `marketplace_fee` tem padrão 0 e só pode ser enviado com marketplace válido.
- `payer.email` é opcional.
- Expiração por `expires`, `expiration_date_from` e `expiration_date_to`.
- `notification_url` por preferência.
- Atualização por `PUT /checkout/preferences/{id}`, inclusive campos de expiração.
- Não há endpoint dedicado de cancelamento da preferência. Encerrar antecipadamente depende de antecipar a expiração, o que precisa de teste.
- A referência consultada não documenta header de idempotência para criação de preferência.
- Pagamentos são consultados por `GET /v1/payments/{id}` e busca por `external_reference`.
- Reembolso por `POST /v1/payments/{id}/refunds`.
- Notificações por tópicos `payment` e `merchant_order`.

**Conclusão:** Preferences é o fluxo clássico, classificado como legado. No painel de criação da aplicação, ela apresentou o aviso “Esta API será descontinuada em breve”.

**Prioridade definida:** Orders é prioritária. Preferences não deve ser a base da implementação definitiva. No laboratório, os comandos de Preferences permanecem somente para comparação.

### Comparação

| Critério | Orders | Preferences |
|---|---|---|
| OAuth de terceiros | Indicado por `marketplace_fee`; uso do token do vendedor precisa de prova | Documentado no Split Payments com token do vendedor |
| Recebimento direto sem comissão | Omitir `marketplace_fee`; confirmar que nada é retido pela plataforma | Omitir `marketplace_fee`; confirmar |
| Idempotência na criação | `X-Idempotency-Key` | Não documentada na referência consultada |
| E-mail do pagador | Obrigatório | Opcional |
| Expiração | `expiration_time` | Janela com datas |
| Cancelamento | Endpoint próprio, com restrição de status | Antecipar expiração por atualização, a validar |
| Reembolso | Pela order, total ou parcial | Pelo pagamento |
| Consulta | Order com pagamentos, reembolsos e chargebacks | Pagamento e merchant order |
| Taxas e líquido | Guia de migração informa que `fee_details` não tem equivalente direto em Orders | `GET /v1/payments/{id}` traz `fee_details`, `net_received_amount` e `money_release_date` |
| Checkout como convidado | Documentado na experiência do Checkout Pro | Disponível no Checkout Pro, sem exigir somente carteira |

### Spikes do Checkout Pro

Executar com o token OAuth de teste da conta vendedora de teste, autorizado pela aplicação PetMi Recebe, e com contas de teste. Não liquidar recebíveis reais. O plano está em [PLANO_SPIKES.md](../../experiments/mercadopago-recebe-poc/docs/PLANO_SPIKES.md).

| ID | Spike | Critério para passar |
|---|---|---|
| CP1 | Orders com o token OAuth de teste da conta vendedora, sem `marketplace_fee` | Order criada; `user_id` igual à conta vendedora autorizada; `application_id` igual à aplicação PetMi Recebe; pagamento creditado a essa conta; nenhum valor para a conta da plataforma |
| CP2 | Referência histórica: comparação com Preferences usando o mesmo token OAuth, sem `marketplace_fee` | Registrar o comportamento da preferência apenas como referência histórica |
| CP3 | Pix | Pagamento Pix aprovado; consulta autenticada mostra status, valor e identificadores |
| CP4 | Cartão | Crédito à vista e parcelado; débito se oferecido; meio e parcelas retornados |
| CP5 | Checkout como convidado | Tutor sem conta Mercado Pago conclui Pix e cartão. Em Orders, verificar efeito de `payer.email` obrigatório quando o tutor não tem e-mail cadastrado |
| CP6 | Expiração e substituição | Validade configurada respeitada; cobrança substituída deixa de aceitar pagamento ou pagamento tardio é detectado |
| CP7 | Cancelamento | Orders: cancelamento nos status permitidos. Preferences: antecipação da expiração impede pagamento |
| CP8 | Webhooks | Notificação local simulada com assinatura válida é aceita e assinatura inválida é recusada. A entrega externa usa a URL HTTPS de teste do laboratório |
| CP9 | Consulta autenticada | Consulta com o token OAuth da conta dona retorna a cobrança; token OAuth de outra conta de teste não retorna |
| CP10 | Reembolso | Reembolso total e parcial pela API; status e valores refletidos na consulta; reembolso feito no painel Mercado Pago também aparece |
| CP11 | Pagamento tardio | Pagamento após expiração, cancelamento local ou substituição gera evento identificável e vai para revisão |
| CP12 | Idempotência | Repetição da mesma chave em Orders devolve a mesma order. Em Preferences, repetição e recuperação após timeout são avaliadas por busca |
| CP13 | Taxas e liberação | Identificar onde obter taxa efetiva, líquido e data de liberação para pagamento criado por cada caminho, inclusive consulta de `/v1/payments/{id}` pelo `reference_id` |
| CP14 | Comissão acidental | Verificar se configuração da aplicação marketplace aplica comissão mesmo sem campo enviado |
| CP15 | Pagador com e-mail diferente do cadastro no Hub | Registrar se o pagamento é aceito quando o e-mail usado no checkout difere do e-mail enviado na criação, e qual e-mail fica registrado. Usar somente contas de teste |
| CP16 | Identificação do recebedor efetivo | `collector_id` do pagamento e da preferência, e `user_id` da order, coincidem com o `user_id` da conta vendedora conectada |

Casos pedidos na aprovação e onde são verificados:

| Caso | Spike |
|---|---|
| Geração de cobrança para tutor sem e-mail cadastrado | CP5, omitindo `payer` |
| Checkout como convidado | CP5 |
| Pagador com e-mail diferente do cadastro no Hub | CP15 |
| Recebimento direto pelo estabelecimento | CP1, CP2 e CP16 |
| Ausência de comissão da plataforma | CP1, CP2 e CP14 |
| Identificação do recebedor efetivo | CP16 |
| Expiração, substituição e cancelamento | CP6 e CP7 |
| Pagamentos tardios | CP11 |
| Reembolso | CP10 |
| Taxas efetivas, valor líquido e data de liberação | CP13 |

Orders é a API do Checkout Pro para a implementação definitiva. CP1, CP5, CP7, CP12 e CP13 validam Orders. CP2 registra Preferences somente como referência histórica.

O tutor sem e-mail não terá o cadastro alterado para exigir e-mail por causa da integração sem discussão dessa decisão. E-mail fictício não é solução de produção.

### Pontos de desenho independentes da API

- Retorno do navegador é sinal de interface. A baixa depende de consulta autenticada.
- Webhook com assinatura válida ainda exige consulta do recurso com o token da conta recebedora, conferindo valor, moeda, referência, recebedor e ambiente.
- Link público da comanda e do lote aponta para `checkout_url` ou `init_point` gravado no intent.
- Pagamento pendente, como Pix aguardando ou análise, não aloca.
- Meios fora do MVP, como boleto e saldo em conta, são excluídos na configuração do checkout se a API permitir. Se ocorrerem, vão para revisão com o meio registrado.

## 5. Financeiro

### Dados a capturar

| Dado | Fonte esperada | Destino proposto |
|---|---|---|
| Identificador da transação | Id do pagamento; id da order ou preferência; `reference_id` | Transação do provedor e referência no ledger |
| Valor bruto | Valor da cobrança do intent e valor da transação | `amount_cents` |
| Valor pago | `paid_amount` ou `total_paid_amount` | `paid_amount_cents` |
| Valor líquido | `transaction_details.net_received_amount` em `/v1/payments/{id}`, a confirmar para Orders | Nova coluna na transação do provedor |
| Taxas efetivas | `fee_details`, com tipo e responsável (`collector` ou `payer`); `charges_details` | Nova estrutura de taxas na transação do provedor |
| Meio de pagamento | `payment_method.id` e `payment_method.type` | `capture_method`, ampliado se necessário |
| Parcelamento | `payment_method.installments` | `installments` |
| Data de aprovação | `date_approved` do pagamento | Nova coluna |
| Data de liberação | `money_release_date`, com situação de liberação | Nova coluna e situação de liberação |
| Reembolsos | `transactions.refunds`, `transaction_amount_refunded`, status `refunded` | Registro de reembolsos e pendência |
| Chargebacks | `transactions.chargebacks`, status `charged_back`, tópico `topic_chargebacks_wh` | Pendência própria |

O guia oficial de migração de Payments para Orders informa que `fee_details[]` não tem equivalente direto documentado em Orders e sugere relatórios de liberação. O spike CP13 define a fonte.

### Aprovação e disponibilidade do dinheiro

- Pagamento aprovado permite reconhecer o recebimento do tutor e alocar o valor bruto no recebível, seguindo a regra atual do Recebe.
- A liberação do dinheiro na conta Mercado Pago do estabelecimento é informação separada.
- `provider_settled_at` hoje registra liquidação informada pela InfinitePay. Para Mercado Pago, guardar a data prevista ou efetiva de liberação sem alterar a alocação.
- A interface distingue “pagamento aprovado” de “dinheiro liberado”.

### Taxas configuradas da clínica

- `hub_clinic_settings.card_machine_fees` contém as taxas configuradas pela clínica.
- A alocação do Recebe envia taxa e líquido nulos ao ledger.
- As taxas efetivas do Mercado Pago ficam na transação do provedor, para conciliação.
- Nenhuma taxa efetiva sobrescreve `card_machine_fees`.
- Preencher o snapshot de taxa em `hub_payments` com valor efetivo do provedor só se houver decisão de produto aprovada. A proposta inicial mantém o comportamento atual e mostra a taxa efetiva ao lado, como dado de conciliação.
- Taxa paga pelo comprador, como juros de parcelamento, é separada da taxa paga pelo estabelecimento.
- `application_fee` diferente de zero gera alerta, porque o MVP não prevê comissão da Ladybug Labs.

### Estornos e chargebacks

- Reembolso total confirmado pela consulta marca `refund_reported` e abre `external_refund`, como hoje.
- Reembolso parcial precisa de registro do valor reembolsado e pendência de revisão. Não marcar a transação inteira como estornada sem regra aprovada.
- Chargeback abre pendência própria e bloqueia nova cobrança sobre o recebível até tratamento.
- Estorno iniciado pelo Hub via API fica fora do primeiro incremento, salvo aprovação. O MVP registra e concilia estornos informados pelo provedor.
- A reversão no ledger usa `hub_reverse_payment_transaction` após tratamento da pendência, conforme o fluxo existente.

### Bloqueios financeiros entre provedores

A generalização foi aprovada como decisão de produto. A proposta detalhada está em [ARQUITETURA_FINANCEIRA.md](../../experiments/mercadopago-recebe-poc/docs/ARQUITETURA_FINANCEIRA.md). Ela não é implementada na Fase 0.

- Uma cobrança InfinitePay e outra Mercado Pago não podem permanecer concorrentes sobre o mesmo recebível.
- Os bloqueios consideram recebíveis compartilhados, independentemente de provedor, canal, comanda ou lote.
- As garantias das migrations 223 a 226 e os fluxos existentes da InfinitePay são preservados.
- Mesma origem: manter o índice único de intent aberto.
- Origens diferentes com recebível compartilhado: estender a regra da migration 225 para bloquear qualquer cobrança aberta de qualquer canal e provedor, incluindo links.
- Troca de provedor em cobrança aberta: substituir a anterior somente depois de invalidar a cobrança no provedor quando a API permitir. Se a invalidação não for confirmada, manter bloqueio ou tratar pagamento tardio como revisão.
- Pagamento recebido em cobrança substituída segue a política atual de `stale_link_payment`.
- Pagamento não alocado, em revisão, estorno pendente e chargeback bloqueiam nova cobrança em qualquer provedor.
- Baixa manual respeita os mesmos bloqueios. A regra atual permite baixa manual com link aberto e substitui o link. Decidir se isso continua para link Mercado Pago, considerando se o checkout pode ser cancelado no provedor.
- Preservar os privilégios restritos definidos na migration 226 em qualquer função alterada.

## 6. Mercado Pago Point

Etapa posterior ao Checkout Pro.

### API de Orders para Point

- `POST /v1/orders` com `type = point`, `external_reference`, valor em `transactions.payments[].amount` e `config.point.terminal_id`.
- `X-Idempotency-Key` obrigatório.
- Terminal em modo `PDV` recebe a order.
- Consulta por `GET /v1/orders/{id}`.
- Cancelamento por `POST /v1/orders/{id}/cancel` em `created` ou `at_terminal`. Em `at_terminal`, exige header `x-allow-cancelable-status: at_terminal`, e a conclusão é assíncrona, confirmada por webhook.
- Reembolso por `POST /v1/orders/{id}/refund`, total ou parcial.
- Simulação em teste por `POST /v1/orders/{id}/events`.
- A API legada de Payment Intents do Point está em substituição pela API de Orders.

### OAuth para contas de terceiros

- A referência de Point informa que integrações em nome de terceiros autenticam as chamadas com OAuth.
- A página de produção do Point indica o fluxo authorization code para operar em nome do vendedor.
- A conexão OAuth do Checkout Pro pode ser reaproveitada, se os escopos cobrirem Point. Confirmar no spike.

### Lojas, caixas e terminais

- Loja: `POST /users/{user_id}/stores` e consultas relacionadas.
- Caixa: criação e consulta por `/pos`; atualização por `/v2/pos/{pos_id}`. Cada caixa permite um terminal associado.
- Terminais: `GET /terminals/v1/list`, com filtro por loja e caixa.
- Modo de operação: `PATCH /terminals/v1/setup`, entre `STANDALONE` e `PDV`.
- O identificador do terminal segue o formato tipo e número de série, por exemplo `NEWLAND_N950__...`.

### Modelos compatíveis

A visão geral oficial de Point lista como terminais que permitem integração com PDV:

- Point Smart 1
- Point Smart 2
- Point Pro 2
- Point Pro 3

Point Mini e Point Air não aparecem nessa lista. A lista deve ser reconferida antes da etapa de Point.

### Associação por unidade

- O schema do Recebe já aceita configuração por unidade.
- Proposta: associar loja do Mercado Pago à unidade do Hub, e terminal a um caixa dessa unidade.
- A cobrança usa o terminal escolhido pelo operador ou o terminal padrão da unidade.
- Terminal precisa pertencer à conta conectada do estabelecimento.

### Envio, cancelamento, reembolso e conciliação

- O Hub cria a order Point e acompanha por webhook do tópico `orders` e consulta autenticada.
- Estados documentados incluem criação, presença no terminal, processamento, falha, cancelamento, reembolso e expiração.
- Cancelamento no terminal pode ser assíncrono. A cobrança continua bloqueando concorrência até confirmação.
- Conciliação usa os mesmos registros de transação, taxas e pendências do Checkout Pro.
- Point entra no painel **Cobrar — Comanda** como opção presencial do provedor Mercado Pago.

### Ambiente de testes

- Credenciais de teste e simulação de estados por `/v1/orders/{id}/events`.
- Validação final exige terminal físico compatível, em modo PDV, vinculado à conta de teste ou à conta piloto.

### Custos e homologação

- A documentação lista como pré-requisitos terminal Point, aplicativo Mercado Pago, conta de vendedor e chave Pix para oferecer Pix.
- O processo oficial inclui criar aplicação, configurar terminal, integrar pagamentos, impressão e notificações, testar, medir a qualidade da integração e subir para produção.
- Taxas variam por meio de pagamento, prazo de recebimento e faturamento do estabelecimento. Valores publicados mudam com promoções e devem ser consultados na conta do estabelecimento.
- Custo do terminal depende do modelo e da oferta vigente.
- Confirmar com o Mercado Pago se integração em nome de terceiros exige cadastro como integrador ou homologação adicional.

### Point físico e Point Tap

| Aspecto | Point físico | Point Tap |
|---|---|---|
| Dispositivo | Terminal Point compatível | Celular Android com NFC e aplicativo Mercado Pago |
| Lista oficial de terminais integráveis | Point Smart 1 e 2, Point Pro 2 e 3 | Não aparece na lista oficial de terminais da integração Point |
| API documentada para iniciar cobrança | Orders com `type = point` e `terminal_id` | Não localizada documentação técnica de desenvolvedor que descreva iniciação via API |
| Menção comercial | Documentação de desenvolvedor | Blog do Mercado Pago cita integração do Point Tap com PDVs, sem contrato técnico |

Point Tap permanece fora do escopo até existir documentação técnica e validação. O fluxo do InfiniteTap não serve de referência para assumir comportamento do Point Tap.

## 7. Arquitetura atual e proposta

### Arquitetura atual

```text
Assinatura SaaS
  Hub → /preapproval com MERCADOPAGO_ACCESS_TOKEN
  Mercado Pago → /api/public/mercadopago/webhook (HMAC do billing)
  → hub_platform_billing_webhook_inbox → assinatura da clínica

PetMi Recebe
  Configuração InfinitePay por clínica (handle + API Key cifrada)
  Cobrar — Comanda → intent (checkout_link | infinite_tap)
  InfinitePay → /api/public/recebe/infinitepay/webhook
  → hub_payment_webhook_inbox → payment_check
  → hub_payment_provider_transactions
  → hub_allocate_provider_transaction → hub_post_payment
  Página pública da comanda/lote → payment_checkout_url
```

### Arquitetura proposta

```text
Assinatura SaaS: sem mudança de fluxo, aplicação e webhook próprios.

PetMi Recebe
  Configurações por clínica:
    InfinitePay (handle + API Key)
    Mercado Pago (OAuth → tokens cifrados + user_id)
  Provedor preferencial por clínica

  Cobrar — Comanda
    → escolhe provedor (preferencial ou selecionado)
    → intent com provider e versão/conexão da conta
    → InfinitePay /links
    ou Mercado Pago Checkout Pro pela API de Orders, com a validação dos spikes
       com token OAuth do estabelecimento e sem comissão

  Webhooks separados:
    /api/public/recebe/infinitepay/webhook
    /api/public/recebe/mercadopago/webhook (HMAC da aplicação do Recebe)
    → hub_payment_webhook_inbox
    → confirmação específica do provedor, por consulta autenticada
    → hub_payment_provider_transactions + dados financeiros
    → hub_allocate_provider_transaction → hub_post_payment

  Bloqueios de concorrência válidos para todos os provedores e canais
```

## 8. Componentes reutilizáveis

- Add-on `recebe`, grants e permissões `hub.recebe.*`.
- Flag `HUB_RECEBE_ENABLED`.
- Tabelas de configuração versionada e segredos cifrados, com ajustes de restrição.
- Criptografia AES-256-GCM e AAD por clínica e provedor.
- Intents, alocações previstas, eventos e pendências.
- Inbox durável do Recebe, com retry e lease.
- `hub_allocate_provider_transaction` e `hub_post_payment`.
- `hub_reverse_payment_transaction`.
- Bloqueios das migrations 225 e 226, generalizados.
- Preparação de recebíveis da comanda.
- Painel **Cobrar — Comanda** e `RecebePaymentSidePanel`.
- Página pública da comanda e do lote, com `payment_checkout_url`.
- Política de pagamento em link substituído.
- Lógica pura de validação HMAC do webhook Mercado Pago.
- Padrão de conciliação periódica do billing.

## 9. Acoplamentos identificados

1. Restrições de banco que aceitam somente `infinitepay`.
2. Segredo restrito a `api_key` e validação do prefixo `inchk_`.
3. Interface do provedor com `handle`, `apiKey` e `paymentCheck` com `slug`.
4. Criação de intent, recuperação e webhook fixos na InfinitePay.
5. Confirmação da inbox dependente de `order_nsu`, `transaction_nsu` e `slug`.
6. Busca de intent e de eventos de estorno por NSU sem filtro de provedor.
7. Notas do ledger com “InfinitePay”.
8. Fallback para Pix quando o método vem vazio na função de alocação e no mapeamento sem exigência de método conhecido.
9. Bloqueio entre origens diferentes limitado a casos com InfiniteTap.
10. Status e configuração do add-on baseados somente na InfinitePay.
11. Textos de interface, mensagens e configurações com nome InfinitePay.
12. Página pública escolhendo o intent aberto mais recente sem filtrar canal.
13. Verificação manual exigindo slug.
14. Ausência de dados de taxa efetiva, líquido, aprovação e liberação na transação.

## 10. Migrations potencialmente necessárias

A numeração parte de 227, próxima após a 226. Confirmar a numeração livre no momento da implementação. Nenhuma migration foi criada.

| Proposta | Conteúdo |
|---|---|
| Provedores | Aceitar `mercadopago` em `provider` das tabelas de configuração, intents, transações e inbox. |
| Segredos OAuth | Aceitar finalidades de access token e refresh token; permitir mais de um segredo por versão, se forem separados. |
| Conexão OAuth | Guardar `user_id`, `live_mode`, escopos, expiração, status, apelido e datas de conexão e revogação. Pode ficar na configuração existente com colunas novas. |
| State OAuth | Tabela de states com hash, clínica, unidade, usuário, ambiente, expiração e consumo único. Guardar verifier PKCE protegido. |
| Provedor preferencial | Preferência por clínica e, se aprovado, por unidade. |
| Identificadores Mercado Pago | Id da order ou preferência no intent; id do pagamento; conta recebedora no intent e na transação. Ajustar obrigatoriedade de `order_nsu`, `transaction_nsu` e `slug` conforme o mapeamento. |
| Dados financeiros | Valor líquido, taxas detalhadas, data de aprovação, data e situação de liberação, valor reembolsado. |
| Reembolsos e chargebacks | Status ou registros para reembolso parcial e chargeback; tipos de pendência correspondentes. |
| Meios de pagamento | Ampliar `capture_method` se boleto ou saldo em conta precisarem ser registrados para revisão. |
| Inbox | Origens de conciliação e notificações de conexão, se necessário. Dedupe adequado a mudanças de status. |
| Concorrência | Generalizar o bloqueio entre origens com recebível compartilhado para todos os provedores e canais. Reaplicar privilégios da 226. |
| Alocação | Nota do ledger conforme o provedor; impedir fallback para Pix com método desconhecido no Mercado Pago. |
| Point, etapa posterior | Canal Point, vínculo de loja, caixa e terminal por unidade. |

Toda alteração de função financeira deve preservar idempotência, locks e restrição de execução a `service_role`.

## 11. Contrato proposto entre provedores

```ts
type TutorPaymentProviderId = 'infinitepay' | 'mercadopago';

type TutorPaymentCapability =
  | 'checkout_link'
  | 'infinite_tap'
  | 'provider_cancel'
  | 'provider_refund'
  | 'financial_details'
  | 'point_terminal';

interface TutorPaymentProvider {
  readonly id: TutorPaymentProviderId;
  readonly capabilities: readonly TutorPaymentCapability[];

  createCheckout(input: {
    intentId: string;
    externalReference: string;
    amountCents: number;
    description: string;
    items: Array<{ title: string; quantity: number; unitPriceCents: number }>;
    payer?: { name?: string; email?: string };
    expiresAt: string;
    notificationUrl: string;
    returnUrls?: { success?: string; pending?: string; failure?: string };
    idempotencyKey: string;
    credentials: ProviderCredentials; // InfinitePay: handle + apiKey; Mercado Pago: token OAuth + user_id
  }): Promise<{
    checkoutUrl: string;
    providerCheckoutId: string; // slug, order id ou preference id
    expiresAt?: string | null;
    requestPayload: Record<string, unknown>;
  }>;

  getCheckoutStatus(input: {
    providerCheckoutId: string;
    externalReference: string;
    credentials: ProviderCredentials;
  }): Promise<ProviderCheckoutStatus>;

  cancelCheckout?(input: {
    providerCheckoutId: string;
    credentials: ProviderCredentials;
  }): Promise<{ cancelled: boolean; pending: boolean }>;

  refund?(input: {
    providerPaymentId: string;
    amountCents?: number;
    idempotencyKey: string;
    credentials: ProviderCredentials;
  }): Promise<{ refundId: string; status: string }>;
}

type ProviderCheckoutStatus = {
  state: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired' | 'refunded' | 'partially_refunded' | 'charged_back' | 'in_dispute';
  receiverAccountId: string | null;
  liveMode: boolean | null;
  payments: Array<{
    providerPaymentId: string;
    status: string;
    amountCents: number;
    paidAmountCents: number | null;
    netAmountCents: number | null;
    fees: Array<{ type: string; amountCents: number; payer: 'collector' | 'payer' | 'unknown' }>;
    method: 'pix' | 'credit_card' | 'debit_card' | 'account_money' | 'ticket' | 'other';
    installments: number;
    approvedAt: string | null;
    moneyReleaseAt: string | null;
    refundedAmountCents: number;
  }>;
  raw: Record<string, unknown>; // sanitizado
};
```

Regras do contrato:

- Credenciais sempre da conta do estabelecimento vinculada ao intent.
- Confirmação financeira somente a partir de consulta autenticada.
- Método desconhecido não vira Pix.
- Capacidades opcionais não são chamadas em provedor que não as declara.
- O contrato do InfiniteTap permanece como está durante a homologação.

## 12. Matriz de capacidades

| Capacidade | InfinitePay link | InfiniteTap | Mercado Pago Checkout Pro | Mercado Pago Point físico | Mercado Pago Point Tap |
|---|---|---|---|---|---|
| Dentro do add-on Recebe | Sim | Sim | Proposto | Etapa posterior | Não assumido |
| Credencial | API Key da clínica | Conta no app | OAuth do estabelecimento | OAuth do estabelecimento | Não definido |
| Link para o tutor | Sim | Não | Sim | Não | Não |
| Pix | Sim | Não | A validar no spike | Sim nos modelos com QR Code e Pix | Não definido |
| Cartão de crédito | Sim | Sim | A validar no spike | Sim | Não definido |
| Cartão de débito | Não registrado no link | Sim | A validar no spike | Sim | Não definido |
| Confirmação servidor a servidor | `payment_check` | Não disponível no MVP assistido | Consulta autenticada e webhook assinado | Consulta e webhook | Não definido |
| Assinatura de webhook | Não | Não se aplica | HMAC `x-signature` | HMAC `x-signature` | Não definido |
| Cancelar no provedor | Não implementado | Não | Orders: sim, com restrição; Preferences: a validar | Sim, pode ser assíncrono | Não definido |
| Reembolso pela API | Não implementado | Registro manual | Sim | Sim | Não definido |
| Taxas efetivas | Não capturadas | Não capturadas | Fonte a validar | Fonte a validar | Não definido |
| Data de liberação | Evento `settled` | Não | `money_release_date` em pagamentos | A validar | Não definido |
| Ambiente de teste | Sem sandbox oficial | Sem sandbox oficial | Contas de teste | Simulação de estados e terminal | Não definido |

## 13. Riscos técnicos e comerciais

| Risco | Impacto | Tratamento proposto |
|---|---|---|
| Orders incompatível com OAuth de terceiros ou com ausência de comissão | Escolha errada de API | Spikes CP1, CP2 e CP14 antes da decisão |
| Aplicação marketplace reter comissão por configuração | Comissão involuntária | Não enviar `marketplace_fee`; conferir `application_fee` em cada pagamento; alerta |
| Mistura com billing SaaS | Evento do tutor alterar assinatura, ou uso do token da plataforma | Aplicação, rota, segredo e inbox separados; validação de `application_id`; sem fallback |
| `payer.email` obrigatório em Orders | Tutor sem e-mail não recebe cobrança | Spike CP5 em Orders. Qualquer regra de e-mail precisa ser discutida antes. Preferences não é adotada como solução, e e-mail fictício não é solução de produção |
| Refresh token de uso único | Renovação concorrente desconecta a conta | Lock por conexão e gravação atômica |
| Revogação pelo estabelecimento | Cobranças falham ou ficam sem conciliação | Webhook `mp-connect`, status de reconexão, bloqueio de novas cobranças |
| Conta diferente na reconexão | Consulta e recebimento em conta errada | Comparar `user_id`; aviso e bloqueio |
| Mesma conta em dois estabelecimentos | Webhook atribuído à clínica errada | Regra de unicidade ou confirmação explícita |
| Pagamento tardio em cobrança cancelada ou substituída | Cobrança duplicada | Consulta, pendência `stale_link_payment`, bloqueio |
| Links de provedores diferentes sobre o mesmo recebível em origens diferentes | Pagamento duplicado | Generalizar bloqueio da migration 225 |
| Taxa efetiva sobrescrever configuração | Relatórios da clínica alterados | Guardar taxa efetiva separada |
| Reembolso parcial e chargeback | Ledger divergente | Registro de valor e pendência específica |
| Método sem correspondente no ledger | Lançamento como Pix incorreto | Excluir meios fora do MVP ou enviar para revisão |
| Notificações de teste | Documentação informa que pagamentos de teste criados com credenciais de teste não enviam notificações; o teste de recepção usa a configuração do painel | Usar simulação do painel e conciliação por consulta |
| Dedupe de webhook ocultar mudança de status | Atualização perdida | Webhook como sinal; sempre consultar estado atual; dedupe por notificação |
| Alteração das funções da 225 durante homologação do InfiniteTap | Regressão no Tap | Branch separada, testes de concorrência do Tap preservados, integração depois de estabilizar |
| Credenciais em logs | Exposição de tokens | Sanitização e testes de log |
| Taxas e prazos comerciais do Mercado Pago | Expectativa do estabelecimento | Exibir que taxas são do contrato do estabelecimento com o Mercado Pago |
| Requisitos de integrador para terceiros | Atraso de produção | Confirmar com Mercado Pago na configuração da aplicação |
| Point Tap sem contrato técnico | Implementação sem confirmação confiável | Fora do escopo |

## Resultados do laboratório em 22/12/2026

### Conexão OAuth

A primeira troca OAuth, às 16:09, retornou HTTP 200, com token iniciado por `TEST-` e sem o campo `live_mode`. Esse token foi descartado pela regra anterior, que exigia `live_mode=false`. O `user_id` retornado foi `3821071960`, diferente da conta vendedora de teste `3818300685`.

Depois do ajuste da validação, a autorização concluída às 16:37 confirmou a conta esperada:

- a troca enviou `test_token=true` e o `code_verifier` do PKCE, com Client ID `2248348805013639`;
- a resposta OAuth omitiu `live_mode`, e o `access_token` começou com `TEST-`;
- o `user_id` do OAuth foi `3818300685`;
- `GET /users/me` retornou HTTP 200, `id=3818300685`, apelido `TESTUSER2597046250865307906`, tags `user_product_seller`, `test_user` e `normal`, `site_id=MLB` e `country_id=BR`;
- os escopos incluíram `offline_access`, `read` e `write`;
- o token foi salvo somente depois dessas verificações.

A conexão OAuth centralizada com a conta vendedora de teste está validada. Isso não homologa a integração financeira.

### Renovação OAuth

Às 16:41, `POST /oauth/token` com `grant_type=refresh_token` e `test_token=true` retornou HTTP 200. O novo `access_token` começou com `TEST`, o `user_id` foi `3818300685`, e `GET /users/me` confirmou novamente a conta de teste `3818300685`, com `site_id=MLB`.

Os escopos permaneceram iguais aos da autorização. O refresh token retornado foi diferente do anterior, e o access token também mudou. A cópia das credenciais anteriores foi preservada antes da renovação. A gravação do arquivo de credenciais usa arquivo temporário e substituição por renomeação.

A reutilização do refresh token anterior não foi testada.

### Criação de Order sem e-mail

Às 16:41, `POST /v1/orders` foi enviado com o token OAuth renovado da conta `3818300685`, valor `1.00`, referência `recebe_poc_order_266c95d2329046eab198` e chave de idempotência `cc6fbf77-2d38-4dc3-a37b-e97151df622f`. O corpo omitiu `payer` e `marketplace_fee`.

A API respondeu HTTP 401, código `invalid_credentials`, com a mensagem: `Test credentials are not supported, use test users with production credentials to sandbox environment and your production credentials to production environment.`

A [referência oficial de criação de order](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-pro/create-order/post) registra esse erro 401 e informa que não há suporte para credenciais de teste. A rejeição se refere à credencial. Ela não responde se Orders aceita a criação sem `payer.email`.

Nenhuma Order foi criada. A tentativa com o e-mail da conta compradora de teste não foi enviada, porque a recusa não decorreu da ausência do e-mail. Credenciais de produção não foram utilizadas.

Ficam pendentes a URL de checkout e a verificação de Application ID, vendedor, valor, moeda, status, comissão e meios de pagamento de uma Order criada. O recebimento direto continua sem confirmação.

### Investigação sobre credenciais de produção de contas de teste

Investigação documental realizada em 22/12/2026, sem nova autorização OAuth, sem obtenção de credenciais e sem chamadas financeiras. A modalidade abaixo é uma proposta e ainda não foi implementada nem executada.

#### Fatos documentados

| Questão | O que a documentação oficial informa | Fonte |
|---|---|---|
| Credenciais de teste da aplicação | Permitem configurar e validar a integração sem processar operações reais. Na documentação de credenciais do Checkout Pro com Orders, o Access Token de teste começa com `APP_USR`. | [Credenciais — Checkout Pro Orders](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/resources/credentials) |
| Prefixo `APP_USR` | Também aparece no Access Token de produção. O prefixo não distingue credencial de teste de credencial de produção. | [Criar aplicação — Checkout Pro](https://www.mercadopago.com.br/developers/en/docs/checkout-pro-preferences/create-application) |
| Prefixo `TEST` no OAuth | A referência do token OAuth descreve `TEST` como “test, only valid in sandbox” e `APP_USR` como “application on behalf of a user”. | [Criar e atualizar token](https://www.mercadopago.com.br/developers/pt/reference/authentication/oauth/_oauth_token/post) |
| `test_token` | Deve ser enviado com valor `true` somente quando se deseja gerar credenciais para testes. O exemplo da documentação de obtenção do token usa `test_token: "false"`. | [Obter Access Token](https://www.mercadopago.com.br/developers/pt/docs/security/oauth/creation) |
| Credenciais de produção da aplicação real | Permitem processar pagamentos reais. | [Credenciais](https://www.mercadopago.com.br/developers/pt/docs/your-integrations/credentials) |
| Contas de teste | Têm recursos semelhantes aos de uma conta real e permitem representar compradores, vendedores ou integradores sem utilizar dados reais. O saldo atribuído é fictício. | [Contas de teste](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/resources/test-accounts) |
| Credenciais de produção de contas de teste | A notícia oficial de 25/06/2024 informa o uso obrigatório de credenciais de produção ao trabalhar com aplicações em contas de teste. A notícia de 17/11/2023 orienta usar o access token das credenciais de produção da conta de teste do vendedor. | [Melhorias no fluxo de testes](https://www.mercadopago.com.br/developers/pt/news/2024/06/26/Improvements-in-the-integration-testing-flow) e [Dúvidas sobre testes](https://www.mercadopago.com.br/developers/pt/news/2023/11/16/Questions-on-how-to-test-your-integration--) |
| Rejeição de Orders | A referência de criação informa, para HTTP 401, que não há suporte para credenciais de teste e orienta usar usuários de teste com credenciais de produção no ambiente sandbox. | [Criar order](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-pro/create-order/post) |
| Comprador | A introdução de testes do Checkout Pro com Orders informa que não é necessária uma conta de teste comprador e orienta realizar a compra sem iniciar sessão, em janela anônima. A notícia de 2024 recomenda pares de usuários comprador e vendedor de teste para prevenir erros de transação entre usuários reais e de teste. | [Introdução aos testes de Checkout Pro Orders](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/integration-test-introduction) |
| Risco de cobrança real | A documentação de Pagamentos rápidos com Orders informa que, se o checkout seguir pelo fluxo convidado e o backend usar o Access Token de produção, a compra poderá gerar uma cobrança real. | [Compra de teste com Pagamentos rápidos](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/integration-test/fast-payments) |
| Webhooks | Checkout Pro com Orders permite configurar URLs separadas para teste e produção. A descrição de `live_mode` informa `true` em produção e `false` em testes. A documentação de notificações de Preferences informa que pagamentos de teste criados com credenciais de teste não enviam notificações. | [Notificações de Checkout Pro Orders](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/notifications), [Notificações opcionais](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/optional-notifications) e [Notificações de Preferences](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/payment-notifications) |
| Refresh token | Só pode ser utilizado uma vez. Depois de utilizado, torna-se inválido. A renovação devolve novo access token e novo refresh token. | [Criar e atualizar token](https://www.mercadopago.com.br/developers/pt/reference/authentication/oauth/_oauth_token/post) e [Renovar Access Token](https://www.mercadopago.com.br/developers/en/docs/security/oauth/renewal) |

O laboratório observou que a troca OAuth com `test_token=true` devolveu access token iniciado por `TEST-`. A API de Orders recusou esse token com HTTP 401 e `invalid_credentials`.

#### Hipóteses ainda não comprovadas

- O OAuth centralizado com `test_token=false`, ou sem esse parâmetro, pode emitir para a conta vendedora de teste `3818300685` uma credencial com prefixo `APP_USR` aceita pela API de Orders. A documentação consultada não descreve esse resultado de forma específica para o fluxo de autorização de um vendedor de teste.
- Essa credencial manteria as operações isoladas no ambiente de teste porque pertenceria a uma conta de teste. O isolamento precisa ser confirmado pela identidade da conta, e não pelo prefixo ou por `live_mode`.
- Uma resposta OAuth ou uma notificação dessa modalidade pode trazer `live_mode=true`, porque a credencial é descrita como credencial de produção de um usuário de teste. Não há observação local desse comportamento.
- O `application_id` das Orders criadas nessa modalidade pode corresponder à aplicação principal `2248348805013639` ou ao identificador `4426428233412464`, visto anteriormente no bloco de credenciais da conta vendedora de teste. A divergência continuaria bloqueada até investigação.

#### Proposta de modalidade adicional

A modalidade adicional seria exclusiva para Orders em sandbox com credencial OAuth da conta vendedora de teste. As regras atuais do token `TEST-` permaneceriam como estão.

Antes de salvar ou usar a nova credencial, todas estas condições seriam obrigatórias:

1. O `user_id` da resposta OAuth seria exatamente `3818300685`.
2. `GET /users/me`, feito com a credencial somente em memória, retornaria `id` exatamente `3818300685`.
3. As tags de `GET /users/me` conteriam `test_user`. O apelido iniciado por `TESTUSER` não substituiria essa tag nesta modalidade.
4. `site_id` seria `MLB`.
5. A troca usaria o Client ID `2248348805013639` da aplicação PetMi Recebe. A Order criada teria `integration_data.application_id` igual a esse identificador. Divergência ou ausência manteria o bloqueio atual.
6. Qualquer conta sem a tag `test_user`, com identificador diferente ou sem confirmação por `GET /users/me` seria bloqueada.
7. A nova credencial ficaria em arquivo próprio, separado de `out/oauth-vendedor.json`, com indicação da modalidade e da origem. O token `TEST-` já obtido não seria substituído.
8. A obtenção da credencial e a criação de Orders teriam autorizações explícitas e independentes. A liberação para obter a credencial não liberaria operações financeiras.
9. Variáveis e credenciais do billing continuariam recusadas.
10. Prefixo do token e `live_mode` seriam registrados como evidência, sem servir isoladamente como prova de isolamento.

O pagamento continuaria fora desta proposta. Se houver pagamento de teste depois, o fluxo deveria usar janela anônima, sem sessão de conta real, e somente meios de pagamento de teste.

As notificações com `live_mode=true` continuariam recusadas pelo receptor atual. Se a modalidade produzir esse valor em notificações de contas de teste, a entrega precisaria ser investigada antes de qualquer alteração dessa proteção.

#### Retenção do backup da renovação

Existem duas cópias das credenciais anteriores à renovação das 16:41:

- `out/oauth-vendedor-antes-renovacao.json`, com access token e refresh token anteriores;
- `out/oauth-vendedor-refresh-anterior.json`, com o refresh token anterior.

Os dois arquivos estão em `out/`, ignorado pelo Git, com permissão `0600`. O refresh token anterior é diferente do refresh token atual. Como a referência oficial informa que o refresh token usado se torna inválido, essas cópias não devem ser tratadas como meio de recuperação da conexão.

Política proposta:

- Manter uma cópia das credenciais anteriores somente durante a renovação, até confirmar que as novas credenciais foram validadas e gravadas.
- Depois dessa confirmação, apagar a cópia anterior e o arquivo do refresh token anterior.
- Se a renovação falhar antes de receber novas credenciais, o arquivo atual permanece inalterado. A cópia adicional pode ser apagada quando for igual ao arquivo atual.
- Se a resposta da renovação chegar, mas a validação ou a gravação falhar, não presumir que o refresh token anterior ainda permite renovar. Registrar a falha sem tokens e exigir nova autorização se a credencial vigente não puder ser usada.
- Não usar as cópias antigas em chamadas de renovação.
- Manter somente as credenciais vigentes de cada modalidade, em arquivos separados.

Os arquivos de backup existentes não foram apagados nesta investigação. O descarte depende de aprovação.

### Implementação da modalidade de credenciais de produção de conta de teste

A investigação documental e a implementação da modalidade adicional foram aprovadas em 22/12/2026. Checkout Pro — Orders e OAuth centralizado continuam como arquitetura prioritária do PetMi Recebe.

A modalidade adicional usa OAuth centralizado com PKCE S256 e envia `test_token=false` na troca e na renovação. A modalidade TEST continua enviando `test_token=true` e mantém as proteções anteriores, inclusive a recusa de `live_mode=true` e de token iniciado por `APP_USR-`.

#### Proteções implementadas

| Exigência | Implementação |
|---|---|
| User ID OAuth | Precisa ser exatamente `3818300685`. |
| `GET /users/me` | Precisa retornar exatamente `3818300685`, com o token somente em memória antes da persistência. A consulta é repetida antes de cada operação financeira. |
| Tag `test_user` | Precisa estar presente nas tags. O apelido iniciado por `TESTUSER` não substitui a tag nesta modalidade. |
| Site | `site_id` precisa ser `MLB`. |
| Aplicação PetMi Recebe | Client ID e Application ID configurados precisam ser `2248348805013639`. A requisição OAuth precisa usar esse Client ID. O Client ID embutido no access token, conforme a composição descrita na referência OAuth, também precisa ser `2248348805013639`. O User ID embutido precisa ser `3818300685`. |
| Contas reais e identidades divergentes | São bloqueadas quando falta a tag `test_user`, quando o identificador difere ou quando `GET /users/me` falha. |
| Billing | Variáveis do billing no `.env` do laboratório continuam recusadas. Uma credencial igual a `MERCADOPAGO_ACCESS_TOKEN`, quando esse valor estiver disponível para comparação, ou igual ao Access Token histórico do laboratório, é recusada. |
| Arquivos separados | A modalidade TEST permanece em `out/oauth-vendedor.json`. A modalidade adicional usa `out/oauth-vendedor-producao-conta-teste.json`, com a modalidade, a origem `oauth_centralizado_test_token_false` e o Client ID registrados. |
| Autorizações independentes | `HUB_RECEBE_MP_POC_EXECUCAO_OAUTH_PRODUCAO_CONTA_TESTE` libera somente a autorização OAuth da modalidade adicional. `HUB_RECEBE_MP_POC_EXECUCAO_ORDERS_PRODUCAO_CONTA_TESTE` libera a criação e a consulta de Orders dessa modalidade e permanece vazia. As liberações da modalidade TEST não liberam a modalidade adicional. Cancelamento e reembolso continuam bloqueados na modalidade adicional. |
| Mistura e fallback | Credencial iniciada por `TEST-` é recusada na modalidade adicional. Credencial iniciada por `APP_USR-` é recusada na modalidade TEST. Credenciais iguais nos dois arquivos são recusadas. Se a credencial da modalidade escolhida estiver ausente, a outra modalidade não é usada. |
| Prefixo e `live_mode` | Na modalidade adicional, esses valores são registrados. `live_mode` ausente, `true` ou `false` não decide sozinho a aceitação. A identidade da conta decide. |
| Application ID da Order | O valor esperado continua `2248348805013639`. O bloqueio de divergência ou ausência permanece. |
| Webhooks | Notificações com `live_mode=true` continuam recusadas. |

A URL de autorização registra a modalidade na autorização pendente. O callback usa essa modalidade para escolher `test_token` e o arquivo de destino.

#### Coexistência das credenciais

A [documentação de gerenciamento de tokens](https://www.mercadopago.com.br/developers/en/docs/security/oauth/management) lista como causas de invalidação a expiração, a troca de senha, a revogação da autorização entre o vendedor e a aplicação, a atualização de credenciais por prevenção a fraude, a limpeza de sessão do usuário e a eliminação da aplicação. A revogação da autorização apaga todos os tokens e concessões temporárias associados.

Essa documentação não informa se uma nova autorização OAuth da mesma combinação de aplicação e vendedor invalida ou substitui os tokens emitidos anteriormente. A referência OAuth informa que o refresh token só pode ser usado uma vez.

O comportamento da coexistência ainda não foi observado, porque a nova autorização da modalidade adicional não foi concluída. Antes de gerar a URL, o laboratório registrou as impressões digitais da credencial TEST vigente em `out/coexistencia-modalidades-oauth.json`, sem armazenar os tokens nesse registro. Depois do callback, a comparação local verifica se o arquivo da modalidade TEST permaneceu inalterado. A validade remota da credencial TEST poderá ser consultada com `oauth:coexistencia --executar`, por `GET /users/me`. Não há fallback automático entre as modalidades.

#### Renovação e retenção

A política de retenção aprovada foi aplicada.

- A credencial TEST vigente foi conferida antes do descarte: usuário `3818300685`, identidade confirmada, refresh token presente e permissão `0600`.
- `out/oauth-vendedor-antes-renovacao.json` e `out/oauth-vendedor-refresh-anterior.json` foram sobrescritos e removidos.
- Durante uma renovação, a cópia das credenciais anteriores existe somente enquanto a renovação está em andamento e é removida ao final.
- O comando `oauth:renovar-token-anterior` e as renovações simultâneas estão bloqueados.
- As impressões digitais dos refresh tokens utilizados ficam registradas para impedir reutilização. Os refresh tokens em si não são guardados nesse registro.
- Se a renovação não devolver um novo refresh token, o refresh token anterior não é mantido para reutilização, e a próxima renovação exige nova autorização.
- Se o Mercado Pago responder à renovação e a validação ou a persistência local falhar, o laboratório registra que é necessária uma nova autorização OAuth daquela modalidade. O mesmo ocorre quando a chamada termina sem resposta confirmada ou quando a renovação é recusada com `invalid_grant`.

#### Testes locais

`npm test`: 52 testes aprovados, sem falhas. `npm run typecheck`: aprovado.

Os testes da modalidade adicional cobrem conta de teste com identidade correta, conta real com prefixo `APP_USR`, conta sem a tag `test_user`, User ID divergente, outro site, `live_mode` ausente, `true` e `false`, credencial do billing, mistura entre modalidades, operação financeira sem autorização explícita, nova validação de identidade antes da operação financeira, aplicação diferente da PetMi Recebe, falha de persistência após rotação do refresh token e descarte das cópias antigas.

#### Nova autorização preparada

Em 22/12/2026, às 17:22, foi gerada uma URL de autorização da modalidade `producao-conta-teste` para a conta vendedora de teste `3818300685`, com Client ID `2248348805013639` e PKCE S256. O receptor local e o túnel estavam acessíveis no momento da geração. A autorização manual e a validação da identidade continuam pendentes. Nenhuma credencial da modalidade adicional foi salva. Nenhuma Order foi criada.

Duas URLs anteriores dessa modalidade foram substituídas. A primeira foi gerada às 17:21:28, enquanto o receptor estava indisponível. A segunda foi gerada às 17:21:57, e a autorização pendente correspondente deixou de existir depois da execução seguinte dos testes locais.

#### Retorno da autorização das 17:27

Às 17:27, o callback da modalidade `producao-conta-teste` chegou ao laboratório. A troca com `test_token=false` e Client ID `2248348805013639` retornou HTTP 200, access token iniciado por `APP_USR` e `live_mode=true`.

O `user_id` do OAuth foi `3821071960`. `GET /users/me` retornou HTTP 200, `id=3821071960`, nome LADYBUG CARE LTDA, site `MLB` e tags `user_product_seller`, `business`, `messages_as_seller` e `normal`, sem a tag `test_user`.

A credencial foi recusada porque a identidade não era `3818300685` e a conta não tinha a tag `test_user`. Ela não foi salva. A autorização pendente foi encerrada após essa recusa. Ao abrir novamente o endereço do callback, a página informou que não havia autorização OAuth pendente.

O arquivo local da credencial TEST da conta `3818300685` permaneceu inalterado. A validade remota dessa credencial ainda não foi consultada.

Às 17:28, foi gerada uma nova URL da modalidade `producao-conta-teste` para nova autorização manual com a conta vendedora de teste `3818300685`. Nenhuma Order foi criada.

#### Autorização concluída às 17:30

A página de retorno informou: “Conta de teste conectada ao laboratório na modalidade de credenciais de produção de conta de teste. Você pode fechar esta página.”

| Verificação | Resultado |
|---|---|
| Troca do código | HTTP 200, `grant_type=authorization_code`, `test_token=false`, `code_verifier` do PKCE presente, Client ID `2248348805013639` |
| `user_id` do OAuth | `3818300685` |
| Prefixo do access token | `APP_USR` |
| `live_mode` na resposta OAuth | `true` |
| `GET /users/me` | HTTP 200; `id=3818300685`; apelido `TESTUSER2597046250865307906`; tags `user_product_seller`, `test_user`, `normal`; `site_id=MLB`; `country_id=BR` |
| Client ID e User ID embutidos no access token | `2248348805013639` e `3818300685` |
| Refresh token | Presente |
| Persistência | `out/oauth-vendedor-producao-conta-teste.json`, permissão `0600`, modalidade `producao-conta-teste` |
| Credencial TEST | Permanece em `out/oauth-vendedor.json`, com prefixo `TEST` e conteúdo local inalterado |
| Operações financeiras | Continuam sem autorização específica |
| Evidências | `out/evidencias/2026-12-22T20-30-58-526Z-oauth-troca-vendedor-producao-conta-teste.json` e `out/evidencias/2026-12-22T20-30-58-711Z-preflight-identidade-vendedor-producao-conta-teste.json` |

A credencial da modalidade adicional foi aceita pela identidade da conta de teste. O prefixo `APP_USR` e `live_mode=true` foram registrados e não foram usados como prova de sandbox.

Às 17:31, `GET /users/me` feito com a credencial TEST anterior retornou HTTP 200 e `id=3818300685`. Depois da nova autorização da mesma aplicação e da mesma conta vendedora, a credencial TEST continuou aceita nessa consulta de identidade. As duas credenciais ficaram salvas em arquivos separados, com access tokens e refresh tokens diferentes. A validade do refresh token da modalidade TEST para uma nova renovação não foi testada. Não há fallback automático entre as modalidades.

#### Primeira Order com a modalidade `producao-conta-teste`

A autorização OAuth dessa modalidade e a primeira criação de Order no sandbox foram aprovadas em 22/12/2026.

Antes do envio, `GET /users/me` retornou HTTP 200, `id=3818300685`, apelido `TESTUSER2597046250865307906`, tags `user_product_seller`, `test_user` e `normal`, e `site_id=MLB`. A credencial salva registra Client ID `2248348805013639`, e o access token contém esse Client ID e o User ID `3818300685`. A credencial da Ladybug Care Ltda, User ID `3821071960`, permaneceu recusada e não foi usada.

A tentativa anterior, feita com a credencial TEST, estava registrada como recusada com HTTP 401 e `invalid_credentials`. Não havia tentativa pendente, resultado ambíguo nem Order bloqueada por Application ID.

A autorização financeira temporária `HUB_RECEBE_MP_POC_EXECUCAO_ORDERS_PRODUCAO_CONTA_TESTE` foi ativada somente para criação e consulta de Orders dessa modalidade.

Às 17:33, `POST /v1/orders` foi enviado com a credencial da modalidade adicional.

| Verificação | Resultado |
|---|---|
| Verificação prévia | `GET /users/me` HTTP 200, conta `3818300685`, tag `test_user`, site `MLB` |
| Corpo enviado | `type=online`, `processing_mode=manual`, `total_amount=1.00`, sem objeto `payer` e sem `marketplace_fee` |
| External reference | `recebe_poc_order_ac10a47d1b044e038cea` |
| Chave de idempotência | `0bd25b7e-0303-4c01-83c8-d2ef03c6ba36`, registrada antes do envio |
| Resposta | HTTP 201 |
| Order | `ORDTST01MAFQB3TNFZB6G4QCMM129EJX` |
| `integration_data.application_id` | `2248348805013639`, igual ao Application ID esperado da PetMi Recebe |
| `user_id` | `3818300685` |
| Valor e moeda | `1.00`, `BRL` |
| Status | `created` |
| External reference retornada | `recebe_poc_order_ac10a47d1b044e038cea` |
| URL de checkout | `https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORDTST01MAFQB3TNFZB6G4QCMM129EJX&pref_id=3818300685-276f2283-9e48-4c5e-9aa8-e0a0a58ffe5a` |
| Comissão e taxas | A resposta não trouxe `marketplace_fee`, `fees`, `fee_details`, `charges` nem `transactions` |
| Meios de pagamento e pagador | A resposta não trouxe `payment_method` nem `payer` |
| Consulta | `GET /v1/orders/ORDTST01MAFQB3TNFZB6G4QCMM129EJX` HTTP 200, com os mesmos identificadores, valor, moeda, status, referência e Application ID |
| Evidências | `out/evidencias/2026-12-22T20-33-31-790Z-order-criar.json` e `out/evidencias/2026-12-22T20-33-36-986Z-order-consultar.json` |

A API aceitou a criação sem `payer.email` e sem o objeto `payer`. A segunda tentativa com o e-mail da conta compradora de teste não foi necessária.

A ausência de campos de comissão na resposta não comprova o recebimento direto pelo vendedor. Essa confirmação depende do pagamento de teste e da consulta financeira posterior.

Depois da consulta, `HUB_RECEBE_MP_POC_EXECUCAO_ORDERS_PRODUCAO_CONTA_TESTE` foi desativada. Uma nova consulta nessa modalidade foi bloqueada por falta de autorização explícita. O cancelamento nessa modalidade também permaneceu bloqueado. Nenhum pagamento, cancelamento ou reembolso foi realizado. O bloqueio de webhooks com `live_mode=true` permaneceu.

Os testes locais terminaram com 52 testes aprovados em três execuções consecutivas, e o typecheck passou. Uma execução imediatamente anterior registrou uma falha, que não se repetiu nas execuções seguintes. O primeiro pagamento de teste aguarda aprovação.

#### Validação manual do checkout e preparação do primeiro pagamento

A avaliação manual do checkout da Order `ORDTST01MAFQB3TNFZB6G4QCMM129EJX` foi registrada em 22/12/2026, sem pagamento.

| Observação | Resultado |
|---|---|
| Sessão autenticada e sessão deslogada | O checkout foi aberto manualmente nas duas condições |
| Sessão deslogada, cartão | O Mercado Pago permitiu selecionar cartão e avançar ao formulário de pagamento sem exigir criação de conta |
| E-mail do comprovante na sessão deslogada | Informado pelo próprio comprador no checkout |
| Sessão deslogada, Pix | A opção Pix não apareceu. Essa limitação fica registrada para investigação posterior |
| Pagamento | Não realizado nesta avaliação |

Às 17:39, a Order existente foi consultada de novo. `GET /users/me` confirmou a conta `3818300685` com a tag `test_user`. A consulta retornou HTTP 200, status `created`, valor `1.00`, moeda `BRL`, `user_id=3818300685`, `application_id=2248348805013639` e a mesma referência externa. A Order continuava válida e sem pagamento. A evidência está em `out/evidencias/2026-12-22T20-39-30-498Z-order-consultar.json`.

O receptor local e o túnel HTTPS permaneceram ativos. O webhook continua recusando notificação com `live_mode=true`, inclusive quando a assinatura confere. Notificações recusadas continuam registradas em `out/webhooks.jsonl`, com `production_notification` e `signature_valid`. Até essa preparação, não havia notificação do Mercado Pago para essa Order.

A modalidade adicional passou a permitir, com autorização financeira explícita, as consultas `pagamento:consultar`, `pagamento:buscar` e `merchant-order:consultar`. Cancelamento, reembolso e pagamento automático continuam bloqueados. Depois do pagamento manual, a verificação prevista é: destinatário, valor bruto, valor líquido, taxas, comissão, status e identificador da transação.

Durante a preparação, a autorização financeira temporária ficou ativa por alguns segundos para a consulta da Order. Nesse intervalo, um teste local executou `order:criar` contra o laboratório real e criou uma segunda Order, `ORDTST01MAFQP3DMH61GAQ39PVW1GENQ`, de R$ 1,00, status `created`, `user_id=3818300685` e `application_id=2248348805013639`. Essa criação não foi solicitada. A Order adicional não foi paga, cancelada nem reembolsada. O teste deixou de chamar criação de Order. A autorização financeira foi desativada em seguida. O primeiro pagamento de teste deve usar somente a Order `ORDTST01MAFQB3TNFZB6G4QCMM129EJX`.

#### Verificação após o aviso de conclusão do pagamento

Às 17:41, depois do aviso de que o pagamento manual havia terminado, a Order `ORDTST01MAFQB3TNFZB6G4QCMM129EJX` foi consultada de novo. `GET /users/me` confirmou a conta `3818300685` com a tag `test_user`. A Order continuou com status `created`, valor `1.00`, moeda `BRL`, sem transação e sem alteração de `last_updated_date`. A busca `GET /v1/payments/search` pela referência `recebe_poc_order_ac10a47d1b044e038cea` retornou HTTP 200 e nenhum pagamento. A consulta foi repetida às 17:42, com o mesmo resultado.

A Order adicional `ORDTST01MAFQP3DMH61GAQ39PVW1GENQ` também permaneceu `created`, e a busca pela referência dela não encontrou pagamento.

O receptor e o túnel continuaram ativos. `out/webhooks.jsonl` permaneceu com 13 registros, todos anteriores e sem notificação do Mercado Pago para essas Orders. Não houve notificação recusada por `live_mode=true` nesta etapa. A proteção do webhook não foi alterada.

Destinatário, valor líquido, taxas, comissão e identificador da transação não puderam ser verificados, porque nenhum pagamento foi localizado. A autorização financeira foi desativada depois dessas consultas. Nenhum pagamento, cancelamento ou reembolso foi executado pelo laboratório.

#### Nova tentativa manual e tela de erro do checkout

Às 17:50, depois de uma nova tentativa manual, a Order `ORDTST01MAFQB3TNFZB6G4QCMM129EJX` foi consultada outra vez. O status continuou `created`, `last_updated_date` permaneceu `2026-12-22T20:33:31.489Z`, e a busca de pagamentos pela referência continuou sem resultado. Nenhum webhook novo chegou.

A pessoa que fez o teste informou que, depois de confirmar o pagamento, o checkout cai na tela com a ilustração de um plugue desconectado. Essa tela não registrou pagamento na Order.

Às 17:52, a pessoa informou que preencheu o e-mail no campo do checkout “adicionar email pra enviar comprovante” e que o fluxo continuou como convidado. A consulta seguinte manteve a Order `created`, sem pagamento e sem webhook novo. A resposta da Order continuou sem objeto `payer`. O e-mail digitado no checkout não alterou o status da Order.

A [documentação de compra de teste com cartões](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/integration-test/test-purchase-with-card) orienta pagar sem sessão no Mercado Pago e, se o checkout pedir e-mail, informar um endereço válido. O fluxo como convidado, com e-mail de comprovante, corresponde a essa orientação.

A Order foi criada sem objeto `payer` e sem `payer.email`. A [documentação de criação de order](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/create-order) e a [referência de criação](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro/create-order/post) informam que `payer.email` é obrigatório em todas as orders de Checkout Pro. A API aceitou a criação sem esse campo. O e-mail informado depois, no checkout, não substituiu esse campo na consulta da Order. Continua sem comprovação se a falha vem da ausência de `payer.email` na criação.

A Order também foi criada sem URLs de retorno e sem URL de notificação. As URLs de retorno são opcionais e explicam o redirecionamento depois do pagamento. Elas não comprovam, sozinhas, a falha observada.

Nenhuma Order nova foi criada nesta verificação. Uma nova Order com o e-mail da conta compradora de teste depende de aprovação específica.

#### Investigação controlada da falha do checkout

A investigação foi feita em 22/12/2026, sem tratar a ausência de `payer.email` como causa já comprovada.

Fatos comprovados:

| Fato | Evidência |
|---|---|
| A Order original foi criada sem `payer` e a API respondeu HTTP 201 | `out/evidencias/2026-12-22T20-33-31-790Z-order-criar.json` |
| O checkout abriu e permitiu cartão como convidado | Avaliação manual registrada anteriormente |
| O e-mail da conta compradora de teste foi informado no campo de comprovante | Relato da pessoa que fez o teste |
| Depois da confirmação, o checkout mostrou a tela do plugue desconectado | Relato e imagem enviados pela pessoa que fez o teste |
| A mesma Order também não concluiu o pagamento com a sessão da conta compradora de teste | Relato posterior da pessoa que fez o teste |
| A Order original permaneceu `created`, sem transação, e a busca de pagamentos ficou vazia | Consultas até 17:57 |
| A Order acidental `ORDTST01MAFQP3DMH61GAQ39PVW1GENQ` também permaneceu `created` e sem pagamento | Consulta às 17:57 |
| Nenhum webhook novo chegou | `out/webhooks.jsonl` continuou com 13 registros |
| O cartão, o vencimento, o código de segurança, o titular `APRO` e o CPF usados correspondem aos dados oficiais de teste | [Compra de teste com cartões](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/integration-test/test-purchase-with-card) e [cartões de teste](https://www.mercadopago.com.br/developers/pt/docs/your-integrations/test/cards) |

Documentação oficial revista:

| Tema | O que a documentação informa | Classificação |
|---|---|---|
| `payer.email` | A [criação de order](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/create-order) e a [referência](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro/create-order/post) marcam `payer.email` como obrigatório em orders de Checkout Pro | Fato documental. A API aceitou a criação sem o campo. A ausência não está comprovada como causa da tela de erro |
| `processing_mode=manual` | É o único valor possível para Checkout Pro. Permite processar a order depois, pelo fluxo de pagamento | Fato. O valor usado é o adequado ao checkout hospedado |
| Parâmetros obrigatórios | `type=online`, `total_amount`, `external_reference`, `processing_mode=manual` e `payer.email` | Fato documental |
| Parâmetros opcionais | `capture_mode`, `expiration_time`, `items`, `config`, `description` e URLs de retorno | Fato documental. URLs de retorno não foram enviadas e não são obrigatórias |
| Sandbox | A referência informa que Orders `created` duram 1 hora no sandbox quando `expiration_time` é omitido. Também informa que o e-mail de sandbox precisa conter `@testuser.com` | Fato documental |
| Convidado | A [visão geral](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/overview) prevê pagamento sem conta Mercado Pago. A compra de teste orienta pagar sem sessão | Fato documental. A falha também ocorreu com a conta compradora autenticada |
| Cartão de teste | Mastercard `5480 8328 0103 3311`, vencimento `11/30`, código `123`, titular `APRO`, CPF `12345678909` | Fato. Os dados usados são compatíveis |
| Tela do plugue | A documentação revista não descreve essa tela nem a associa a um código de erro | Ausência de causa documentada |
| OAuth centralizado | A trilha de Checkout Pro — Orders descreve Access Token da aplicação. A documentação de marketplace diz que Checkout Pro usa o Access Token do vendedor obtido por OAuth. Não há, nessas páginas, uma limitação explícita que impeça o pagamento de uma Order criada com token OAuth de conta de teste | Hipótese em aberto. A criação com OAuth já foi aceita |

Hipóteses ainda não comprovadas:

- ausência de `payer.email` na criação;
- limitação do pagamento quando a Order foi criada com credencial OAuth da modalidade `producao-conta-teste`;
- falha interna do checkout depois da confirmação, sem registro na Order;
- expiração da Order. Às 17:57 a Order original ainda estava `created`, cerca de 24 minutos depois da criação.

A investigação não encontrou parâmetro incompatível que impedisse o teste comparativo. `processing_mode`, URLs de retorno e os demais parâmetros foram mantidos.

Antes da nova Order, as autorizações da modalidade adicional foram separadas em consulta, criação, cancelamento e reembolso. A autorização combinada antiga deixou de liberar operações. Testes automatizados passaram a ser bloqueados antes de qualquer chamada externa, mesmo com autorização manual ativa. Os testes passaram a rodar em série. Uma execução paralela falhou porque o arquivo `out/oauth-pendente.json` desapareceu durante o teste de PKCE; essa corrida entre testes que compartilham `out/` é a causa encontrada para a falha intermitente. Depois da execução em série, três execuções seguidas tiveram 53 testes aprovados, e o typecheck passou.

Às 17:58 foi criada uma única Order comparativa, com os mesmos parâmetros da Order original e com `payer.email` da conta compradora de teste.

| Campo | Resultado |
|---|---|
| Order | `ORDTST01MAFRR0FAZ1HY1ATBWB4402CH` |
| Resposta | HTTP 201 |
| Valor e moeda | `1.00` `BRL` |
| Status | `created` |
| `user_id` | `3818300685` |
| `application_id` | `2248348805013639` |
| `processing_mode` | `manual` |
| Referência | `recebe_poc_order_5b840c554df140d4a81a` |
| Idempotência | `f48de21f-29b8-44ec-bfcc-0e709eb85849` |
| `payer.email` enviado | e-mail da conta compradora de teste, domínio `@testuser.com` |
| Consulta | HTTP 200, mesmos identificadores, sem objeto `payer` na resposta |
| Checkout | `https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORDTST01MAFRR0FAZ1HY1ATBWB4402CH&pref_id=3818300685-964ec41b-b649-4ac4-8180-045162f94b50` |
| Evidências | `out/evidencias/2026-12-22T20-58-02-998Z-order-criar.json` e `out/evidencias/2026-12-22T20-58-09-161Z-order-consultar.json` |

A resposta trouxe `client_token`. Esse valor foi omitido das evidências e a sanitização passou a ocultá-lo. As autorizações de consulta e criação foram desativadas depois da consulta. Nenhum pagamento, cancelamento ou reembolso foi executado. O próximo passo é o pagamento manual como convidado dessa Order comparativa.

#### Resultado do pagamento manual da Order comparativa

Às 18:13, a pessoa que fez o teste informou que o checkout da Order comparativa continuou mostrando o ícone de desconectado. A consulta das 18:14 confirmou:

| Order | Status | `last_updated_date` | Pagamento |
|---|---|---|---|
| `ORDTST01MAFRR0FAZ1HY1ATBWB4402CH` | `created` | igual à criação, `2026-12-22T20:58:02.617Z` | busca pela referência `recebe_poc_order_5b840c554df140d4a81a` retornou zero resultados |
| `ORDTST01MAFQB3TNFZB6G4QCMM129EJX` | `created` | igual à criação | sem alteração |
| `ORDTST01MAFQP3DMH61GAQ39PVW1GENQ` | `created` | igual à criação | sem alteração |

Nenhum webhook novo chegou. A inclusão de `payer.email` na criação não alterou o resultado do checkout. A ausência desse campo deixa de ser hipótese suficiente para explicar a falha. As demais hipóteses permanecem abertas: credencial OAuth da modalidade `producao-conta-teste`, falha do checkout depois da confirmação e configuração da aplicação. Nenhum cenário novo foi executado.

#### Mudança da linha de investigação, sem nova Order

Em 22/12/2026, a criação de novas Orders foi interrompida. O pagamento falhou em três cenários: Order sem `payer.email` com comprador convidado; a mesma Order com a conta compradora de teste autenticada; e Order com `payer.email` com comprador convidado. Em todos, o checkout mostrou o ícone de plugue desconectado depois da confirmação, sem criar transação, alterar a Order ou enviar webhook. A ausência de `payer.email` deixa de ser hipótese principal.

Nenhuma Order ou Preference nova foi criada. Nenhuma credencial nova foi obtida. Nenhum pagamento, cancelamento ou reembolso foi executado. As autorizações financeiras da modalidade adicional permaneceram vazias.

##### Diagnóstico do navegador

O procedimento abaixo identifica a requisição que falha, sem exportar HAR e sem armazenar cartão, cookie, token ou credencial.

1. Usar somente janela anônima e conta de teste. Não entrar com conta real.
2. Abrir o Chrome DevTools antes de confirmar o pagamento. Na aba Network, marcar Preserve log e filtrar Fetch/XHR. Na aba Console, observar somente mensagens de erro.
3. Abrir o checkout de uma Order já existente, se ela ainda estiver `created` e dentro da validade de sandbox. Não criar Order nova para esta captura.
4. Depois do ícone de desconectado, localizar a última requisição com status diferente de sucesso, ou a navegação para uma URL de erro. Relatos públicos associam uma tela genérica de falha do Checkout Pro ao caminho `/checkout/v1/payment/redirect/.../fatal/`. Essa associação é hipótese até a captura confirmar o caminho.
5. Anotar somente: caminho do endpoint, sem query string; método HTTP; status HTTP; código e mensagem de erro depois de sanitizar; e request ID ou correlation ID, se o header ou o corpo trouxer `x-request-id`, `x-correlation-id` ou `router-request-id`.
6. Não copiar corpo da requisição, headers `Authorization` ou `Cookie`, número de cartão, CVV, validade, token, `client_token` ou e-mail. Não usar Save all as HAR.
7. Encerrar a captura e enviar apenas os cinco campos sanitizados.

A Order comparativa `ORDTST01MAFRR0FAZ1HY1ATBWB4402CH` foi criada às 17:58. A referência oficial informa validade de 1 hora no sandbox quando `expiration_time` é omitido. Essa captura só deve ocorrer se a Order ainda estiver válida. As Orders anteriores já ultrapassaram essa janela.

##### Documentação e relatos

| Tema | O que a fonte informa | Classificação |
|---|---|---|
| Checkout Pro — Orders | A [criação de order](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/create-order) autentica com o Access Token da aplicação e exemplifica credencial de teste. `processing_mode=manual` é o valor de Checkout Pro. A resposta devolve `checkout_url`. | Fato documental. A criação com o token OAuth da modalidade adicional já foi aceita. O pagamento não foi concluído. |
| Orders e credencial de teste | A [referência de criação](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro/create-order/post) recusa credencial de teste e orienta usar credenciais de produção de usuários de teste no sandbox. | Fato. A modalidade TEST já recebeu HTTP 401 `invalid_credentials`. |
| Credencial `APP_USR` | A [documentação de credenciais](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/resources/credentials) informa que o Access Token de teste dessas integrações começa com `APP_USR`. O prefixo não distingue teste de produção. | Fato. A modalidade adicional obteve `APP_USR` com `live_mode=true` para a conta `3818300685`. |
| Conta de teste | A [compra de teste](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/integration-test/test-purchase-with-card) orienta pagar sem sessão no Mercado Pago. A página de [contas de teste](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/resources/your-integrations/test/accounts) informa que a conta de teste não acessa Credenciais nem Qualidade da integração. | Fato. O vendedor de teste não consulta o painel de credenciais da aplicação. |
| OAuth de terceiros | A [introdução ao OAuth](https://www.mercadopago.com.br/developers/pt/docs/security/oauth/introduction) reserva o authorization code para agir em nome de terceiros. | Fato documental. |
| Marketplace | A [criação da configuração de Split](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/create-configuration) pede modelo Marketplace para o vendedor autorizar a aplicação. A [integração do checkout](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace) usa o token OAuth do vendedor e exemplifica Checkout Pro com Preferences e `marketplace_fee`. | Fato documental para Split. Não há, nessas páginas, prova de que Orders com OAuth e sem comissão conclui o pagamento. |
| Modelo da aplicação | [Dados da integração](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/additional-content/your-integrations/application-details) exibem o modelo da integração quando o produto oferece essa opção. URL de redirecionamento é pedida quando a integração é Marketplace ou usa authorization code. | Fato documental. O laboratório não registrou o modelo escolhido na criação da aplicação PetMi Recebe. |
| Tela do plugue | A documentação oficial revista não descreve essa tela. A discussão pública [Checkout Pro: It's painfully hard to test](https://github.com/mercadopago/sdk-js/discussions/62) registra falha genérica do checkout de teste, inclusive um relato de 2025 em que o token OAuth do vendedor falhou no sandbox e a credencial da própria conta da aplicação concluiu o pagamento. | Relato técnico, não documentação oficial. Não comprova a causa neste laboratório. |
| Qualidade e homologação | A [qualidade da integração](https://www.mercadopago.com.br/developers/pt/docs/integration-quality) mede aplicações com pagamento de credencial produtiva. Não foi encontrada exigência oficial de homologação prévia para o checkout de teste. | Ausência de requisito documentado para esta falha de sandbox. |

A configuração da aplicação como integração para a própria conta pode interferir. A documentação de Split pede modelo Marketplace para operar em nome de vendedores. O OAuth da conta `3818300685` e a criação da Order foram aceitos, então o modelo atual não impediu a autorização nem a criação. Continua sem comprovação se esse modelo impede o pagamento hospedado. A conferência do campo **Modelo da integração**, em Dados da integração, é somente leitura e não altera a aplicação.

##### Testes de controle propostos, sem execução

Preferences permanece ferramenta de diagnóstico. Ela não substitui Orders na arquitetura definitiva.

| Teste | O que isola | Condição atual |
|---|---|---|
| Captura do DevTools na Order já criada | A requisição que falha depois da confirmação | Não cria recurso. Depende da Order comparativa ainda válida. |
| Conferência do modelo da aplicação | Se a aplicação está como integração para a própria conta ou como Marketplace | Somente leitura. Não altera o painel. |
| B. Preferences com a credencial OAuth já validada da conta `3818300685` | Se a falha acompanha o OAuth mesmo fora de Orders | O laboratório ainda não libera `preferencia:criar` na modalidade adicional. Não usar `sandbox_init_point`. Não enviar `marketplace_fee`. |
| A. Orders com credencial própria da conta vendedora de teste, sem OAuth | Se a falha pertence ao OAuth centralizado | Orders já recusou a credencial TEST. A conta de teste não acessa o painel de credenciais. A credencial da conta real dona da aplicação continua bloqueada. |

Sequência com maior capacidade de identificar a causa:

1. Captura sanitizada do DevTools, se a Order comparativa ainda estiver válida.
2. Conferência somente leitura do modelo da aplicação.
3. Teste B, depois de autorização específica e de liberação diagnóstica de Preferences nessa modalidade.
4. Teste A, somente se existir credencial própria da conta de teste que Orders aceite, sem usar conta real e sem fallback para a credencial da aplicação dona.

Interpretação prevista, ainda não observada:

| Resultado | Leitura |
|---|---|
| B falha como Orders | A falha não fica restrita à API de Orders. OAuth, modelo da aplicação ou sandbox passam à frente. |
| B conclui e Orders continua falhando | A falha fica associada ao checkout de Orders. |
| A conclui e o fluxo OAuth continua falhando | O OAuth centralizado, ou o uso da aplicação em nome de terceiro, passa a ser a hipótese principal. |
| A e B falham | Sandbox ou configuração da aplicação ficam mais fortes do que a escolha entre Orders e Preferences. |
| A não puder ser executado com credencial da conta de teste | O teste A fica bloqueado. Não substituir pela credencial da conta real. |

A captura do DevTools, a conferência do modelo da aplicação e o teste A não foram executados nessa proposta. O teste B foi autorizado em seguida.

#### Teste de controle B — Preferences, criação diagnóstica

Em 22/12/2026, a criação de Preferences foi liberada somente como diagnóstico na modalidade `producao-conta-teste`. A autorização `HUB_RECEBE_MP_POC_EXECUCAO_PREFERENCIA_DIAGNOSTICO_PRODUCAO_CONTA_TESTE` não libera Orders, cancelamento, reembolso nem expiração de Preference. A consulta de Preference ficou na autorização de consulta. Uma segunda Preference diagnóstica fica impedida depois do registro local. Preferences continua fora da arquitetura definitiva.

Às 18:09, as três Orders anteriores foram consultadas de novo. Todas continuaram `created`, com `last_updated_date` igual à criação e sem objeto de transação. As buscas de pagamento pelas referências `recebe_poc_order_ac10a47d1b044e038cea`, `recebe_poc_order_8b8ab5cea64d424c8778` e `recebe_poc_order_5b840c554df140d4a81a` retornaram HTTP 200 e zero resultados. `out/webhooks.jsonl` permaneceu com 13 registros.

Em seguida foi criada uma única Preference:

| Campo | Resultado |
|---|---|
| Requisição | `POST /checkout/preferences`, R$ 1,00, e-mail da conta compradora de teste, sem `marketplace_fee` |
| Resposta | HTTP 201 |
| ID | `3818300685-a93c43bf-9012-4834-8597-2b6ecf5998c1` |
| Referência | `recebe_poc_pref_diag_b_20261222` |
| `collector_id` | `3818300685` |
| `client_id` | `2248348805013639` |
| `marketplace` | `MP-MKT-2248348805013639` |
| `marketplace_fee` | `0` |
| `init_point` | `https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=3818300685-a93c43bf-9012-4834-8597-2b6ecf5998c1` |
| `sandbox_init_point` | Devolvido pela API e não utilizado. A [referência de criação](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro-preferences/create-preference/post) orienta usar `init_point` nos testes |
| Consulta | HTTP 200, mesmos identificadores, `preference_expired=false` |
| Pagamento | Busca pela referência retornou zero resultados |
| Evidências | `out/evidencias/2026-12-22T22-09-49-380Z-preferencia-criar.json` e `out/evidencias/2026-12-22T22-09-56-561Z-preferencia-consultar.json` |

O corpo enviado não incluiu `marketplace` nem `marketplace_fee`. A resposta associou a Preference ao marketplace da aplicação PetMi Recebe e devolveu comissão 0. Isso registra o comportamento da API. Não comprova o valor líquido depois de um pagamento.

A [referência de criar preferência](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro-preferences/create-preference/post) informa que `marketplace_fee` é a taxa cobrada pelo proprietário da aplicação, com padrão 0, e que essa propriedade só pode ser enviada se houver marketplace válido. A documentação de [Split Payments](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace) descreve a divisão automática quando há comissão de marketplace e informa que a taxa do Mercado Pago sai primeiro. Com `marketplace_fee=0`, a documentação é compatível com recebimento pelo vendedor descontado apenas das taxas do provedor. A comprovação financeira depende do pagamento de teste.

Os testes locais terminaram com 54 testes aprovados, e o typecheck passou. As autorizações de consulta e de Preference diagnóstica foram desativadas depois da criação e da consulta. Nenhuma Order nova foi criada. Nenhum pagamento, cancelamento ou reembolso foi executado. O próximo passo é o pagamento manual da Preference, com captura sanitizada do DevTools.

## 14. Plano de spikes

### Credenciais próprias — histórico

Estes spikes registram a investigação anterior. Não fazem parte da execução do MVP.

| ID | Spike | Critério |
|---|---|---|
| CR1 | Identidade da conta recebedora | `GET /users/me` coincide com o User ID esperado |
| CR2 | Conta divergente ou resposta de produção | Operação interrompida; credencial com `live_mode=true` bloqueada. O bloqueio posterior à resposta não é suficiente como proteção preventiva |
| CR3 | Credencial inválida | Resposta registrada; nenhuma cobrança criada com ela |
| CR4 | Assinatura isolada por aplicação | Assinatura de outra aplicação recusada no endpoint da primeira |
| CR5 | Substituição com cobrança aberta | Registrar se a cobrança continua consultável |
| CR6 | Separação do billing | Nenhuma variável ou endpoint do billing usado |

### OAuth — fluxo principal do MVP

| ID | Spike | Critério |
|---|---|---|
| OA1 | Authorization code com aplicação independente e conta vendedora de teste | Tokens e `user_id` recebidos; `live_mode` coerente |
| OA2 | PKCE S256 habilitado | Fluxo conclui com verifier; troca sem verifier é recusada |
| OA3 | `state` inválido, expirado e reutilizado | Callback recusado |
| OA4 | Renovação com refresh token | Novos tokens recebidos; token anterior deixa de renovar |
| OA5 | Renovações simultâneas | Uma renovação efetiva; conexão continua válida |
| OA6 | Revogação pelo vendedor | Webhook `application.deauthorized`; chamadas seguintes recusadas |
| OA7 | `GET /users/me` | Conta identificada com `site_id` MLB |
| OA8 | Escopos | Escopos concedidos permitem checkout, consulta e reembolso |

### Checkout Pro

Spikes CP1 a CP14 da seção 4.

### Isolamento do billing

| ID | Spike | Critério |
|---|---|---|
| IS1 | Evento da aplicação do Recebe enviado à rota do billing em ambiente de teste | Nenhuma alteração de assinatura |
| IS2 | Evento da aplicação de billing enviado à rota do Recebe | Rejeitado por assinatura ou `application_id` |
| IS3 | Notificação de pagamento do estabelecimento | Associada somente à clínica dona do `user_id` |

### Point, etapa posterior

| ID | Spike | Critério |
|---|---|---|
| PT1 | Listar terminais com token OAuth | Terminais da conta do estabelecimento retornados |
| PT2 | Order Point em terminal de teste ou simulação | Estados e webhook recebidos |
| PT3 | Cancelamento em `at_terminal` | Resultado confirmado por webhook |
| PT4 | Point Tap | Somente se houver documentação técnica oficial; verificar se o dispositivo aparece como terminal e aceita order |

## 15. Roadmap incremental

| Fase | Entrega | Gate |
|---|---|---|
| 0 | Aprovação deste discovery, documentação e laboratório isolado | Aprovação registrada; laboratório preparado |
| 1 | Spikes de OAuth, Checkout Pro e isolamento | API do Checkout Pro escolhida com evidência |
| 2 | Base multiprovedor: restrições, contrato de provedor, seleção de provedor, provedor preferencial, generalização dos bloqueios | InfinitePay e InfiniteTap sem regressão |
| 3 | OAuth: conexão, callback, PKCE, tokens cifrados, renovação, desconexão e identificação da conta | Conta de teste conectada e isolada do billing |
| 4 | Checkout Pro: criação, link no painel e na página pública, lote, expiração, substituição e cancelamento | Cobrança de teste gerada para comanda e lote |
| 5 | Webhooks, consulta autenticada, inbox e conciliação | Pagamento Pix e cartão alocado uma única vez |
| 6 | Financeiro: taxas efetivas, líquido, liberação, reembolso, reembolso parcial e chargeback | Pendências e bloqueios corretos; taxas da clínica preservadas |
| 7 | Homologação em staging com piloto | Aceite do piloto |
| 8 | Point físico | Depois do Checkout Pro estável e de spike próprio |
| — | Point Tap | Somente com documentação técnica e validação |

Cada fase segue o ciclo do projeto: implementação e testes do módulo, depois smoke direcionado. Deploy e regressão completa ficam para etapas próprias.

## 16. Estratégia de testes

### Unitários

- Validação de assinatura do webhook do Recebe, incluindo `data.id` de order em maiúsculas.
- State OAuth: uso único, expiração, vínculo com usuário e clínica.
- Criptografia dos tokens e AAD.
- Renovação concorrente.
- Mapeamento de status, meios e parcelas do Mercado Pago.
- Método desconhecido não vira Pix.
- Cálculo e armazenamento de taxas efetivas sem alterar `card_machine_fees`.
- Separação entre aprovação e liberação.
- Reembolso total, parcial e chargeback.
- Roteamento de eventos entre billing e Recebe.
- Seleção do provedor preferencial e do link público.

### Integração com PostgreSQL

- Estender `recebeTapConcurrency.pg.integration.test.ts` para combinações:
  - link InfinitePay e link Mercado Pago na mesma origem;
  - link InfinitePay na comanda e link Mercado Pago no lote com recebível compartilhado;
  - link Mercado Pago e InfiniteTap;
  - baixa manual com cobrança Mercado Pago aberta;
  - pagamento não alocado, estorno e chargeback de qualquer provedor.
- Idempotência de alocação com transações Mercado Pago.
- Privilégios das funções alteradas restritos a `service_role`.
- Isolamento entre clínicas na leitura de tokens e no processamento de webhooks.

### Interface

- Configuração com dois provedores e provedor preferencial.
- Painel **Cobrar — Comanda** mostrando o provedor da cobrança e permitindo escolha quando houver dois conectados.
- Página pública da comanda e do lote com link Mercado Pago.
- Pendências de pagamento online com eventos Mercado Pago.
- Testes existentes do painel unificado e do InfiniteTap continuam passando.

### Homologação

- Contas de teste de vendedor e comprador.
- Pix, cartão, convidado, expiração, cancelamento, pagamento tardio, reembolso e webhook duplicado.
- Regressão direcionada de InfinitePay, InfiniteTap e assinatura SaaS.
- Playwright filtrado pelos fluxos do Recebe. Regressão completa somente no gate.

## 17. Configurações no Mercado Pago Developers

A configuração de OAuth, URL de redirecionamento e PKCE faz parte do fluxo principal. O passo a passo manual está em [CONFIGURACAO_APLICACAO.md](../../experiments/mercadopago-recebe-poc/docs/CONFIGURACAO_APLICACAO.md).

A aplicação **PetMi Recebe** foi criada com Checkout Pro e API de Orders. A configuração adicional de OAuth e webhook ainda não foi realizada.

O passo a passo de configuração está em [CONFIGURACAO_APLICACAO.md](../../experiments/mercadopago-recebe-poc/docs/CONFIGURACAO_APLICACAO.md). A proposta de endereço HTTPS do laboratório está em [TUNEL_HTTPS.md](../../experiments/mercadopago-recebe-poc/docs/TUNEL_HTTPS.md).

Caminhos locais do laboratório, na porta 8787:

```text
/oauth/callback
/webhooks/mercadopago
```

O nome público depende do domínio atribuído ao túnel. As URLs públicas usam esses mesmos caminhos.

1. Criar aplicação nova para **PetMi Recebe**, separada da aplicação de assinaturas do Hub.
2. Selecionar pagamentos online e Checkout Pro.
3. Definir o modelo de integração adequado a operar em nome de vendedores por OAuth. Confirmar se o modelo marketplace é exigido e se ele implica comissão padrão.
4. Cadastrar URLs de redirecionamento OAuth estáticas, uma para staging e outra para produção, se a aplicação permitir; caso contrário, usar aplicações separadas por ambiente.
5. Habilitar PKCE no fluxo authorization code.
6. Solicitar escopo `offline_access` para renovação.
7. Configurar webhooks da aplicação do Recebe:
   - URL de teste: `https://<backend-staging>/api/public/recebe/mercadopago/webhook`;
   - URL de produção: equivalente no backend de produção, somente na etapa de produção;
   - tópicos: orders ou pagamentos, conforme a API escolhida; `mp-connect`; chargebacks; reclamações, se necessário para conciliação.
8. Guardar o segredo de assinatura dessa aplicação em variável própria do Recebe.
9. Guardar `client_id` e `client_secret` dessa aplicação em variáveis próprias do Recebe.
10. Criar usuários de teste vendedor e comprador.
11. Registrar o identificador da aplicação para validação de `application_id`.
12. Para Point, na etapa posterior: confirmar requisitos de integrador e preparar terminal compatível em modo PDV.
13. Confirmar com o Mercado Pago se há exigência de homologação ou avaliação de qualidade para produção com contas de terceiros.

Não reutilizar `MERCADOPAGO_ACCESS_TOKEN` nem `MERCADOPAGO_WEBHOOK_SECRET`.

## 18. Estimativa de esforço por fase

Estimativa para uma pessoa de engenharia, em dias úteis. Depende do resultado dos spikes e da estabilidade da homologação do InfiniteTap.

| Fase | Estimativa |
|---|---|
| 1. Spikes de OAuth, Checkout Pro e isolamento | 3 a 5 dias |
| 2. Base multiprovedor e bloqueios de concorrência | 4 a 6 dias |
| 3. OAuth completo | 4 a 6 dias |
| 4. Checkout Pro no painel, página pública e lote | 5 a 7 dias |
| 5. Webhooks, consulta e conciliação | 4 a 6 dias |
| 6. Taxas, liberação, reembolsos e chargebacks | 4 a 6 dias |
| 7. Homologação em staging e ajustes | 3 a 5 dias |
| **Total do MVP Checkout Pro** | **27 a 41 dias** |
| 8. Point físico, posterior | 8 a 12 dias |

### Estimativa revisada após a aprovação

A revisão considera o reaproveitamento do add-on, dos intents, da inbox, da alocação, da criptografia, dos bloqueios existentes, do painel **Cobrar — Comanda** e da validação HMAC.

| Etapa | Estimativa revisada |
|---|---|
| Laboratório | 3 a 5 dias |
| Generalização do Recebe | 3 a 5 dias |
| OAuth | 3 a 5 dias |
| Checkout | 4 a 5 dias |
| Conciliação | 3 a 4 dias |
| Taxas efetivas | 2 a 3 dias |
| Estornos | 2 a 3 dias |
| Homologação | 3 a 4 dias |
| **Total do MVP Checkout Pro** | **23 a 34 dias** |

### Estimativa histórica com credenciais próprias

Este modelo não foi adotado. A tabela permanece como registro da comparação.

| Etapa | Estimativa proposta |
|---|---|
| Laboratório | 2 a 4 dias |
| Generalização do Recebe | 3 a 5 dias |
| Configuração com credenciais próprias | 3 a 4 dias |
| Checkout | 4 a 5 dias |
| Conciliação | 3 a 5 dias |
| Taxas efetivas | 2 a 3 dias |
| Estornos | 2 a 3 dias |
| Homologação | 3 a 4 dias |
| **Total do MVP Checkout Pro** | **22 a 33 dias** |

Detalhes em [PLANO_INCREMENTAL.md](../../experiments/mercadopago-recebe-poc/docs/PLANO_INCREMENTAL.md).

## 19. Branch e SHA recomendados como base

| Item | Recomendação |
|---|---|
| Base | `staging` |
| SHA | `d243841d9ab67ae5881f898256cb2a2fd1c0fc51` |
| Branch de implementação | `feat/hub-recebe-mercadopago`, aprovada, baseada nesse SHA |
| Documento | Registrado no commit `3d7907d0` e atualizado com a aprovação |

Motivos:

- Esse SHA contém o painel unificado **Cobrar — Comanda**, a preparação de recebíveis, o InfiniteTap e as migrations 223 a 226, incluindo a restrição de privilégios da 226 em `0a3c75a0`.
- `main` e `release/prod-autosave-clinico-impressao` não contêm a correção da migration 226.
- A branch `feat/hub-infinity-pay`, em worktree separado, está em commit anterior ao estado atual do Recebe.

Cuidados durante a homologação do InfiniteTap:

- Não implementar Mercado Pago diretamente em `staging`.
- Se a homologação do InfiniteTap gerar novas correções em `staging`, atualizar a branch de implementação com essas correções antes de integrar, preservando os bloqueios.
- Migrations do Mercado Pago devem usar numeração posterior às migrations que entrarem durante a homologação.
- Alterações nas funções da migration 225 devem manter os testes de concorrência do InfiniteTap.

O commit local `8bb00f94` da branch `staging`, com a mensagem `checkpoint before checking out feat/hub-recebe-mercadopago`, contém `backend/scripts/seed-prod-pilot-r1-proposal.ts` e a alteração de `packages/hub-ui/node_modules/.vite/vitest/results.json`. Esse commit não foi enviado ao remoto e não faz parte desta fase.

## 20. Pendências para aprovação

| # | Pendência | Situação após esta aprovação |
|---|---|---|
| 1 | Aprovar as decisões propostas de produto | Resolvida. As decisões de produto listadas na aprovação foram aprovadas, com as ressalvas da Fase 0. |
| 2 | Autorizar os spikes da fase 1, com aplicação e contas de teste do Mercado Pago | Parcialmente resolvida. A criação do laboratório isolado e a preparação dos spikes estão autorizadas. A execução dos spikes aguarda a configuração da aplicação nova e das contas de teste. Cobranças reais continuam sem autorização. |
| 3 | Definir se a troca de provedor em cobrança aberta exige cancelamento confirmado no provedor anterior | Pendente de decisão. |
| 4 | Definir o tratamento de boleto e saldo em conta Mercado Pago: excluir do checkout ou registrar para revisão | Pendente de decisão. A documentação de Preferences informa que dinheiro em conta não pode ser excluído; boleto pode ser excluído pelo tipo `ticket`. |
| 5 | Definir se reembolso iniciado pelo Hub entra no MVP | Pendente de decisão. O spike CP10 verifica o reembolso pela API no laboratório, sem definir se o Hub iniciará reembolsos. |
| 6 | Definir se a mesma conta Mercado Pago pode ser conectada a mais de um estabelecimento | Pendente de decisão. |
| 7 | Definir se o provedor preferencial pode variar por unidade | Pendente de decisão. O suporte a provedor preferencial foi aprovado, sem definir variação por unidade. |
| 8 | Aprovar a branch e o SHA de base | Resolvida. Aprovada a branch `feat/hub-recebe-mercadopago`, baseada no SHA `d243841d9ab67ae5881f898256cb2a2fd1c0fc51`. |
| 9 | Decidir se o MVP adota credenciais próprias por estabelecimento | Resolvida. O MVP segue com OAuth centralizado e PKCE. A investigação sobre credenciais próprias permanece como documentação histórica, sem oferta em produção. |
| 10 | Autorizar a implementação definitiva no Hub | Parcialmente resolvida. A0 aprovada. Somente a A1 está autorizada. A2 a A9 continuam sem autorização. |

A integração definitiva continua aguardando autorização posterior.

## Fontes oficiais consultadas

- [OAuth — obter access token](https://www.mercadopago.com.br/developers/pt/docs/security/oauth/creation)
- [OAuth — renovar access token](https://www.mercadopago.com.ar/developers/en/docs/security/oauth/renewal)
- [OAuth — criar e renovar token](https://www.mercadopago.com.ar/developers/en/reference/authentication/oauth/_oauth_token/post)
- [OAuth — gerenciamento e invalidação de tokens](https://www.mercadopago.com.br/developers/en/docs/security/oauth/management)
- [Split Payments — configuração e OAuth](https://www.mercadopago.com.br/developers/en/docs/split-payments/split-1-1/integration-configuration/create-configuration)
- [Split Payments — integração do checkout](https://www.mercadopago.com.ar/developers/en/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace)
- [Checkout Pro com Orders — criar order](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/create-order)
- [Checkout Pro com Orders — referência de criação](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-pro/create-order/post)
- [Checkout Pro com Orders — consultar order](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-pro/get-order/get)
- [Checkout Pro com Orders — reembolsos e cancelamentos](https://www.mercadopago.com.br/developers/en/docs/checkout-pro-orders/refunds-cancellations)
- [Checkout Pro com Orders — webhooks](https://www.mercadopago.com.br/developers/en/docs/checkout-pro-orders/resources/notifications/webhooks)
- [Checkout Pro com Orders — visão geral](https://www.mercadopago.com.br/developers/en/docs/checkout-pro-orders/overview)
- [Checkout Pro — criar preferência](https://www.mercadopago.com.ar/developers/en/reference/online-payments/checkout-pro-preferences/create-preference/post)
- [Checkout Pro — atualizar preferência](https://www.mercadopago.com.ar/developers/en/reference/online-payments/checkout-pro-preferences/update-preference/put)
- [Checkout Pro — validade da preferência](https://www.mercadopago.com.br/developers/en/docs/checkout-pro-preferences/additional-settings/term-of-preference)
- [Notificações opcionais, incluindo mp-connect e chargebacks](https://www.mercadopago.com.br/developers/en/docs/checkout-api-orders/optional-notifications)
- [Consultar pagamento](https://www.mercadopago.com.br/developers/en/reference/online-payments/subscriptions/get-payment/get)
- [Migração de Payments para Orders](https://www.mercadopago.com.ar/developers/en/docs/checkout-api-orders/resources/migrate-payments-to-orders)
- [Point — visão geral](https://www.mercadopago.com.br/developers/pt/docs/mp-point/overview)
- [Point — referência da API](https://www.mercadopago.com.br/developers/pt/reference/in-person-payments/point/overview)
- [Point — processamento de pagamentos](https://www.mercadopago.com.br/developers/pt/docs/mp-point/payment-processing)
- [Point — configurar terminal](https://www.mercadopago.com.br/developers/pt/docs/mp-point/configure-terminal)
- [Point Tap no Android](https://www.mercadopago.com.br/blog/point-tap-android-vender-sem-maquininha)
- [Integração do Mercado Pago ao PDV](https://www.mercadopago.com.br/blog/integracao-mercado-pago-pdv-erp-api)
