# Plano de configuração do Mercado Pago no Hub com credenciais próprias

**Situação:** documentação histórica. O MVP adotou **OAuth centralizado com PKCE**. O plano abaixo, de configuração com credenciais próprias, **não será oferecido em produção**. A investigação contratual está preservada em [VIABILIDADE_CREDENCIAIS_PROPRIAS.md](./VIABILIDADE_CREDENCIAIS_PROPRIAS.md).

Nenhuma migration, flag ou tela do Hub foi alterada.

## Credenciais e identificadores

| Dado | Necessidade | Uso |
|---|---|---|
| Access Token da aplicação do estabelecimento | Obrigatório e secreto | Autenticar criação, consulta, cancelamento e reembolso de Orders. |
| Assinatura secreta dos webhooks da aplicação do estabelecimento | Obrigatório e secreto | Validar o HMAC das notificações dessa aplicação. A documentação informa que a assinatura secreta é exclusiva de cada aplicação. |
| Número da aplicação | Obrigatório para conferência | Comparar com `integration_data.application_id` da order e com `application_id` da notificação, quando presente. |
| User ID da conta recebedora | Obtido pelo Hub com `GET /users/me` | Identificar a conta que recebe o pagamento e comparar com `user_id` da order e `collector_id` do pagamento. O administrador confirma a conta exibida antes da ativação. |
| Public Key | Não necessária para o fluxo servidor do Checkout Pro por Orders | É usada no frontend de outras integrações. Não pedir no MVP. |
| Client ID e Client Secret | Não necessários no modelo histórico de credenciais próprias | São usados pelo OAuth centralizado adotado no MVP. |

O ambiente da credencial acompanha a configuração: teste ou produção. O prefixo `APP_USR` aparece no Access Token de teste dessas integrações, conforme a página de credenciais, e também é usado em produção. O prefixo não distingue o ambiente.

## Validação da identidade da conta

1. O administrador com `hub.recebe.manage` informa o Access Token, a assinatura secreta do webhook e o número da aplicação.
2. O backend consulta `GET /users/me` com o Access Token informado.
3. Se a consulta falhar, a configuração não fica pronta.
4. O Hub mostra o identificador, o apelido e o país retornados.
5. O país precisa ser Brasil, com `site_id = MLB`.
6. O administrador confirma que essa é a conta que deve receber os pagamentos.
7. A configuração só passa a `ready` depois da validação do token, da confirmação da conta e da validação do webhook.
8. Na criação da order, o `user_id` retornado precisa coincidir com a conta confirmada. Divergência impede disponibilizar o link e abre revisão.
9. O `application_id` retornado precisa coincidir com o número da aplicação cadastrado.

## Armazenamento criptografado

Reaproveitar o mecanismo AES-256-GCM de `backend/src/modules/hub/recebe/recebeSecrets.ts`, a chave `HUB_TUTOR_PAYMENT_SECRETS_KEK` e as versões de configuração existentes.

Ajustes necessários na implementação futura:

- `encryptApiKey` exige o prefixo `inchk_`. Criar uma função de cifragem própria para o Mercado Pago, reutilizando o algoritmo e o AAD, sem alterar a validação da InfinitePay.
- A tabela `hub_tutor_payment_provider_secrets` tem `config_version_id` como chave primária e `purpose` restrito a `api_key`.
- Proposta: guardar Access Token e assinatura secreta do webhook juntos em um conteúdo cifrado, com finalidade `mp_credentials`. A substituição dos dois segredos fica atômica na mesma versão.
- O AAD inclui clínica, provedor `mercadopago`, versão da configuração e finalidade. Um conteúdo cifrado de uma clínica não pode ser decifrado no contexto de outra clínica ou da InfinitePay.
- A interface mostra somente os últimos caracteres e a identificação da conta.
- Segredos não retornam em respostas da API, logs, URLs ou armazenamento do navegador.
- Nenhuma credencial fica em variável global do backend. `MERCADOPAGO_ACCESS_TOKEN` e `MERCADOPAGO_WEBHOOK_SECRET` continuam exclusivos do billing SaaS.

## Rotação e substituição

- Cada substituição cria uma nova versão de configuração, como já ocorre na InfinitePay.
- A nova credencial passa por `GET /users/me` antes de substituir a versão atual.
- Se a nova credencial pertencer à mesma conta e à mesma aplicação, a substituição é rotação.
- Se a conta ou a aplicação mudar, o Hub exige confirmação explícita e aplica a regra de cobranças abertas.
- A documentação de renovação informa que, ao renovar credenciais de produção, as credenciais antigas permanecem ativas por 12 horas. Depois desse prazo, a credencial anterior deixa de funcionar.
- A versão anterior fica retida enquanto houver cobrança aberta vinculada a ela e enquanto a credencial anterior ainda for aceita. Ela é usada somente para consultar, cancelar ou conciliar as cobranças dessa versão.
- A renovação da assinatura secreta do webhook é independente. Durante a troca, o Hub pode aceitar a assinatura anterior por um período curto e registrado, somente se a assinatura nova ainda não validar. A duração desse período precisa ser definida antes da implementação.

## Webhooks por estabelecimento

Cada estabelecimento configura as notificações na própria aplicação, seguindo o guia do PetMi.

Proposta de endereço:

```text
https://<backend>/api/public/recebe/mercadopago/webhook/<identificador-aleatorio-da-configuracao>
```

- O identificador é aleatório, longo e exclusivo da configuração do estabelecimento.
- Ele seleciona a configuração e o segredo de assinatura correspondente.
- Ele não é a única prova de autenticidade. A assinatura HMAC precisa ser válida com o segredo dessa configuração.
- A rota é diferente de `/api/public/mercadopago/webhook`, usada pelo billing.
- Os eventos ficam em `hub_payment_webhook_inbox`, separados da inbox SaaS.
- Eventos previstos: Order (Mercado Pago), pagamentos, chargebacks e reclamações, conforme os tópicos que o teste confirmar para Orders do Checkout Pro.
- A página geral de webhooks associa o tópico `orders` a Checkout Transparente, Point e QR Code, e associa `payment` ao Checkout Pro. O spike CP8 registra quais tópicos chegam para orders do Checkout Pro.
- A documentação informa que a URL configurada durante a criação do pagamento tem prioridade sobre a URL do painel. Orders do Checkout Pro precisa ser verificada quanto a esse comportamento.
- A validação da configuração do webhook ocorre quando uma notificação assinada chega ao endereço daquela configuração, inclusive a simulação do painel. Antes disso, o webhook fica como pendente de validação.

## Identificação segura do estabelecimento

1. O identificador do endereço seleciona a configuração candidata.
2. A assinatura é validada com o segredo dessa configuração.
3. O `user_id` e o `application_id` da notificação, quando presentes, são comparados com os identificadores salvos.
4. O recurso é consultado com o Access Token da mesma configuração.
5. A consulta confere order, `external_reference`, valor, moeda, ambiente, conta recebedora e aplicação.
6. O intent localizado precisa pertencer à mesma clínica, ao provedor `mercadopago` e à mesma conta recebedora.
7. Divergência grava o evento sem efeito financeiro e abre revisão.

O parâmetro `?cliente=(nomedovendedor)`, citado na documentação para identificar múltiplas contas, pode ser alterado por quem conhece a URL. Ele não substitui a assinatura nem a consulta autenticada.

## Proteção contra uso cruzado

- Uma credencial é lida somente pela clínica e pela versão vinculadas.
- O mesmo Access Token não pode ficar ativo em dois estabelecimentos. A comparação usa o identificador da conta e da aplicação, sem guardar o token em texto aberto para busca.
- A mesma conta Mercado Pago em mais de um estabelecimento continua pendente de decisão de produto.
- Uma notificação recebida no endereço de um estabelecimento e assinada com o segredo de outro é recusada.
- Consulta de cobrança com credencial de outro estabelecimento não confirma pagamento.
- Não há fallback para credencial de outro estabelecimento nem para o token do billing.

## Credenciais inválidas ou revogadas

- Resposta de autenticação recusada marca a configuração como `error`, com mensagem sem segredo.
- Novas cobranças Mercado Pago ficam bloqueadas.
- Cobranças abertas continuam bloqueando concorrência com outros provedores e canais até resolução.
- A conciliação dessas cobranças fica pendente e visível para o administrador.
- O estabelecimento recebe orientação para cadastrar uma credencial válida da mesma conta.
- Pagamento já confirmado não é desfeito por falha posterior da credencial.
- O Hub não troca automaticamente para a InfinitePay nem para outra conta.

## Cobranças abertas durante a troca

| Situação | Comportamento proposto |
|---|---|
| Nova credencial da mesma conta e mesma aplicação | Novas cobranças usam a nova versão. Cobranças abertas continuam associadas à versão com que foram criadas e são consultadas com uma credencial válida da mesma conta. |
| Credencial anterior expirada após renovação | Se a nova credencial for da mesma conta, consultar as cobranças antigas com a nova credencial. Confirmar esse acesso no spike CR5. |
| Nova credencial de outra conta ou outra aplicação | Impedir a troca enquanto houver cobrança Mercado Pago aberta, pagamento não conciliado ou estorno pendente. Depois da resolução, exigir confirmação da nova conta. |
| Cancelamento da cobrança aberta antes da troca | Cancelar no Mercado Pago e confirmar o cancelamento pela consulta antes de liberar a substituição por outra conta. |

## Registro histórico sobre migração para OAuth

O OAuth centralizado com PKCE foi adotado desde o MVP. O texto seguinte registra a proposta anterior de migração.

- A configuração registra a origem da credencial: `credencial_propria` ou `oauth`.
- O restante do fluxo usa a mesma interface de credencial do provedor: token, conta recebedora, aplicação e segredo de webhook.
- A migração futura cria nova versão com origem `oauth`, mantendo a identificação da conta.
- Cobranças antigas preservam a versão usada na criação.
- O código e a documentação de OAuth já produzidos permanecem no laboratório, marcados como experimentais.
- A tabela de state e a renovação de refresh token só entram se a etapa futura de OAuth for aprovada.

## Reaproveitamento da InfinitePay

| Estrutura existente | Reaproveitamento para Mercado Pago |
|---|---|
| Configuração por clínica e unidade, única por provedor | Mesma tabela, com `provider = mercadopago`. |
| Versões de configuração | Histórico de substituição e vínculo das cobranças com a versão usada. |
| Segredos cifrados com AES-256-GCM e AAD | Mesmo algoritmo, com finalidade e validação específicas do Mercado Pago. |
| Status `incomplete`, `ready`, `error` e `disabled` | Estados da configuração. A validação do webhook pode acrescentar estado próprio. |
| Permissão `hub.recebe.manage` | Cadastro e substituição das credenciais. |
| Tela de configuração do Recebe | Acrescentar a seção Mercado Pago, mantendo a seção InfinitePay. |
| Intents, inbox, transações, pendências e alocação | Fluxo financeiro comum, com confirmação específica de cada provedor. |

O comportamento da configuração InfinitePay e do InfiniteTap permanece preservado. A separação entre provedores fica no campo `provider`, na finalidade do segredo, nas rotas de webhook e na confirmação de pagamento.
