# Plano de execução dos spikes

Os spikes da API ainda não foram executados. A simulação local de webhooks foi executada com segredos fictícios, sem chamar o Mercado Pago.

## Decisão do MVP

O fluxo principal é o **OAuth centralizado com PKCE S256**, usando a aplicação independente **PetMi Recebe**, criada com Checkout Pro e API de Orders.

Orders é a API prioritária. Preferences permanece somente como referência histórica.

Os spikes de credenciais próprias CR1 a CR6 ficam preservados como histórico. Esse modelo não é oferecido em produção e não é executado pelas chamadas do laboratório.

Todos os comandos rodam em `experiments/mercadopago-recebe-poc`. Sem `--executar`, a requisição à API é apenas exibida.

## Regras da execução

- Usar somente o token OAuth de teste obtido pela autorização da conta de teste vendedora.
- Autorizar em janela anônima, com a conta de teste vendedora.
- Declarar `HUB_RECEBE_MP_POC_AMBIENTE=teste`.
- Não enviar `marketplace_fee`.
- Não usar credenciais do billing SaaS.
- Não usar credenciais de produção.
- Não usar dados de tutores.
- Não usar e-mail fictício como solução para tutor sem e-mail.
- O cenário sem e-mail omite `payer`.
- Valor padrão de R$ 5,00, com limite de R$ 20,00.
- Reembolso exige `--confirmar-reembolso-teste`.
- Evidências sanitizadas ficam em `out/evidencias/`.

## Proteção preventiva contra credenciais de produção

A verificação de `live_mode` depois de uma operação financeira não impede essa operação. O laboratório aplica as verificações antes do envio:

1. A troca e a renovação OAuth pedem `test_token=true`.
2. A resposta OAuth precisa informar `live_mode=false`. Caso contrário, o token é descartado e não é salvo.
3. Antes de salvar o token, `GET /users/me` precisa identificar conta de teste do site MLB, pelo sinal `test_user` nas tags ou pelo apelido iniciado por `TESTUSER`.
4. O identificador dessa conta precisa coincidir com `HUB_RECEBE_MP_POC_SELLER_USER_ID` e com o `user_id` retornado pelo OAuth.
5. Antes de cada consulta ou operação autenticada posterior, inclusive criação, cancelamento e reembolso, `GET /users/me` é repetido com as mesmas exigências.
6. Token salvo sem a confirmação de conta de teste é recusado.
7. O Access Token da aplicação não autentica as chamadas.

`GET /users/me` é uma consulta de identidade e não cria cobrança. Se a conta não puder ser confirmada como conta de teste, nenhuma operação financeira é enviada.

## OAuth

| ID | Execução | Critério |
|---|---|---|
| OA1 | `oauth:url --conta=vendedor` e troca automática pelo callback, ou `oauth:trocar --url=... --executar` | Tokens e `user_id` recebidos; `live_mode=false`; conta de teste confirmada antes de salvar o token. |
| OA2 | Fluxo com PKCE e `oauth:trocar --url=... --sem-verifier --executar` | Fluxo com verifier conclui; troca sem verifier é recusada com PKCE ativo. Se for aceita, o token não é salvo. |
| OA3 | Retorno com `state` alterado, repetido ou expirado | Callback recusado. |
| OA4 | `oauth:renovar --conta=vendedor --executar` e `oauth:renovar-token-anterior --conta=vendedor --executar` | Novos tokens recebidos e validados como teste; refresh token anterior recusado. |
| OA5 | `oauth:renovar-simultaneo --conta=vendedor --executar` | Registrar resultados e validade da conexão. |
| OA6 | Revogação da autorização pela conta de teste vendedora | `application.deauthorized` registrado; chamada seguinte recusada. |
| OA7 | `conta --conta=vendedor --executar` | Conta de teste identificada com `site_id` MLB. |
| OA8 | `oauth:escopos --conta=vendedor` | Escopos concedidos permitem checkout, consulta e reembolso; `offline_access` presente. |

## Checkout Pro

| ID | Execução | Critério |
|---|---|---|
| CP1 | `order:criar --conta=vendedor --email-conta-teste --executar`, pagar em teste e `order:consultar --id=... --executar` | Order criada com o token OAuth de teste; `user_id` da conta vendedora autorizada; `application_id` da aplicação PetMi Recebe; crédito nessa conta; sem valor para a plataforma. |
| CP2 | Referência histórica, opcional: `preferencia:criar --conta=vendedor --sem-email --executar` | Registrar Preferences somente como comparação histórica. |
| CP3 | Pagar a order com Pix e executar `order:consultar` e `pagamento:consultar` | Pix aprovado, com status, valor e identificadores. |
| CP4 | Pagar a order com cartão de teste à vista e parcelado; débito se aparecer | Meio e parcelas retornados. |
| CP5 | `order:criar --conta=vendedor --sem-email --executar`; concluir o checkout sem login na conta Mercado Pago | Registrar a resposta de Orders sem `payer.email` e se o convidado conclui Pix e cartão. Se Orders recusar a criação sem e-mail, levar o resultado para decisão, sem exigir e-mail no cadastro do tutor e sem usar e-mail fictício. |
| CP6 | `order:criar --conta=vendedor --email-conta-teste --expiracao=PT5M --executar`; criar outra order como substituição | Validade respeitada; substituição ou pagamento tardio identificável. |
| CP7 | `order:cancelar --conta=vendedor --id=... --executar` e consultar a order | Order cancelada nos status permitidos; tentativa de pagamento posterior registrada. |
| CP8 | Iniciar `webhook:servidor`; executar `webhook:simular --id=<order>` e `webhook:simular --id=<order> --assinatura-invalida`. Depois, observar a entrega externa na URL HTTPS de teste | Assinatura válida recebe HTTP 200. Assinatura inválida recebe HTTP 401. Notificação com `live_mode=true` é recusada. |
| CP9 | Autorizar a segunda conta com `oauth:url --conta=vendedor2`; consultar a mesma order e o mesmo pagamento com `--conta=vendedor` e `--conta=vendedor2` | O token OAuth da conta dona retorna o recurso. O token OAuth de outra conta de teste não retorna. As contas identificadas por `GET /users/me` precisam ser diferentes. |
| CP10 | `order:reembolsar --conta=vendedor --id=<order> --valor=1 --confirmar-reembolso-teste --executar`; depois reembolso total de teste; consultar a order | Reembolso parcial e total refletidos na consulta. Reembolso feito no painel da conta de teste também aparece. |
| CP11 | Tentar pagar order expirada, cancelada ou substituída e consultar a order e buscar pela referência | Pagamento tardio identificável, se ocorrer, e encaminhado para revisão. |
| CP12 | Executar duas vezes `order:criar --conta=vendedor --email-conta-teste --idempotencia=<mesma chave> --executar` | A repetição da mesma chave devolve a mesma order. |
| CP13 | `order:consultar --conta=vendedor --id=<order> --executar` e `pagamento:consultar --conta=vendedor --id=<payment_id> --executar` | Localizar taxa efetiva, valor líquido e informação de liberação. |
| CP14 | Consultar `fee_details` e `charges_details` do pagamento de teste | Nenhuma comissão da Ladybug Labs. |
| CP15 | `order:criar --conta=vendedor --email-diferente=<e-mail de outra conta de teste> --executar` e pagar usando outro e-mail de teste | Registrar aceitação e e-mail efetivamente registrado. |
| CP16 | Comparar `user_id` do token OAuth, `GET /users/me`, `user_id` da order e `collector_id` do pagamento com `HUB_RECEBE_MP_POC_SELLER_USER_ID` | Recebedor efetivo igual à conta vendedora autorizada. |

## Isolamento do billing

| ID | Situação nesta fase |
|---|---|
| IS1 | Não executar contra a rota de billing. Fica para a fase de integração, sem interferir na homologação existente. |
| IS2 | O receptor local recusa assinatura que não corresponda ao segredo da aplicação do endpoint e recusa notificação cujo `application_id` difere da aplicação PetMi Recebe. A rota definitiva do Recebe não é criada nesta fase. |
| IS3 | Registrar `user_id` e `application_id` das notificações e comparar com a aplicação e a conta configuradas. |

## Histórico — credenciais próprias

Estes registros não fazem parte da execução do MVP. O comando com `--credenciais-proprias` é recusado.

| ID | Registro histórico | Critério registrado |
|---|---|---|
| CR1 | Identidade associada ao Access Token da aplicação | `GET /users/me` comparado ao User ID esperado. |
| CR2 | Conta divergente ou resposta de produção | Bloqueio dependente de resposta posterior foi considerado insuficiente como proteção preventiva. |
| CR3 | Credencial inválida | Resposta de credencial inválida. |
| CR4 | Assinatura isolada por aplicação | Assinatura de outra aplicação recusada no endpoint da primeira. A simulação local continua disponível. |
| CR5 | Substituição de credencial com cobrança aberta | Consulta após substituição. |
| CR6 | Separação do billing | Leitura exclusiva do `.env` do laboratório. Essa proteção continua ativa. |

## Resultado da simulação local de webhooks

Executada em 22/12/2026, somente em `127.0.0.1`, com segredos fictícios temporários. O arquivo `.env` temporário foi removido depois do teste.

| Envio | Resultado |
|---|---|
| Assinatura válida da aplicação principal no endpoint principal | HTTP 200, `signature_valid: true` |
| Assinatura inválida no endpoint principal | HTTP 401, `signature_valid: false` |
| Assinatura da segunda aplicação no endpoint da primeira | HTTP 401, `signature_valid: false` |
| Assinatura da segunda aplicação no endpoint da segunda | HTTP 200, `signature_valid: true` |
| Assinatura válida com `live_mode=true` | HTTP 401, `signature_valid: false` |
| Assinatura válida com `application_id` de outra aplicação | HTTP 401, `signature_valid: false` |
| Callback OAuth com `state` inválido e sem autorização pendente | HTTP 400 |

Esse resultado valida a conferência local da assinatura simulada. Ele não comprova a entrega de notificações pelo Mercado Pago.

## Registro dos resultados

Para cada spike, registrar:

- data;
- API usada;
- comando;
- status HTTP;
- identificadores do recurso, sem tokens;
- conta recebedora e aplicação;
- resultado em relação ao critério;
- arquivo de evidência em `out/evidencias/`;
- dúvida que precise de decisão.

Os arquivos de `out/` não entram no Git.
