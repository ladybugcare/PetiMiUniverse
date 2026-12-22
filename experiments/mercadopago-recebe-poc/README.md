# Laboratório isolado — PetMi Recebe + Mercado Pago

Fase 0. Este diretório permite preparar e executar testes das APIs do Mercado Pago sem frontend do Hub, sem banco, sem billing SaaS e sem o pipeline financeiro do Recebe.

O laboratório não cria migrations e não altera código de produção.

## Decisão do MVP

O MVP segue com **OAuth centralizado e PKCE S256**.

- A aplicação **PetMi Recebe**, criada no Mercado Pago Developers com Checkout Pro e API de Orders, é a aplicação central que os estabelecimentos autorizam.
- Essa aplicação é independente da aplicação do billing SaaS.
- Cada estabelecimento autoriza a própria conta Mercado Pago.
- O pagamento é recebido diretamente na conta do estabelecimento.
- A Ladybug Labs não cobra comissão.
- Orders é a API do Checkout Pro. Preferences permanece apenas como referência histórica.
- Point físico fica para etapa posterior. Point Tap fica fora do MVP.

A investigação sobre credenciais próprias permanece em [Viabilidade do modelo de credenciais próprias](./docs/VIABILIDADE_CREDENCIAIS_PROPRIAS.md) e em [Plano histórico de configuração com credenciais próprias](./docs/CONFIGURACAO_HUB_CREDENCIAIS.md). Esse modelo não é oferecido em produção e não é usado pelas chamadas do laboratório.

## Documentos

- [Configuração da aplicação, OAuth e credenciais](./docs/CONFIGURACAO_APLICACAO.md)
- [Endereço HTTPS do laboratório](./docs/TUNEL_HTTPS.md)
- [Plano de execução dos spikes](./docs/PLANO_SPIKES.md)
- [Proposta de generalização dos bloqueios financeiros](./docs/ARQUITETURA_FINANCEIRA.md)
- [Plano incremental e estimativas](./docs/PLANO_INCREMENTAL.md)
- [Histórico: viabilidade do modelo de credenciais próprias](./docs/VIABILIDADE_CREDENCIAIS_PROPRIAS.md)
- [Histórico: plano de configuração com credenciais próprias](./docs/CONFIGURACAO_HUB_CREDENCIAIS.md)
- [Discovery](../../docs/architecture/HUB_RECEBE_MERCADO_PAGO_DISCOVERY.md)

## Isolamento e segurança

- Lê somente `experiments/mercadopago-recebe-poc/.env`.
- Usa variáveis com prefixo `HUB_RECEBE_MP_POC_`.
- Recusa o arquivo de configuração se ele contiver `MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET` ou outras variáveis do billing.
- Não chama endpoints de assinatura, como `/preapproval`.
- As cobranças e consultas usam somente o token OAuth salvo da conta autorizada.
- O Access Token da aplicação, associado ao modelo histórico de credenciais próprias, não é usado nas chamadas.
- A troca e a renovação OAuth enviam `test_token=true`.
- O token OAuth só é salvo quando a resposta informa `live_mode=false` e quando `GET /users/me` identifica uma conta de teste do site MLB, igual ao User ID esperado e ao `user_id` do token.
- Antes de cada consulta ou operação autenticada, o laboratório repete `GET /users/me` e exige novamente a conta de teste. A criação, o cancelamento e o reembolso só são enviados depois dessa verificação.
- Um token salvo sem a confirmação de teste e de conta de teste é recusado.
- Credencial que indicar produção ou conta que não seja de teste fica bloqueada.
- A URL de redirecionamento precisa ser HTTPS, terminar em `/oauth/callback` e não pode apontar para Railway, `petmi.app`, Vercel ou endereço local.
- A URL de autorização sempre inclui PKCE S256 e os escopos `offline_access read write`.
- A troca do código exige o `code_verifier`, exceto no teste negativo do spike OA2. Se essa troca negativa for aceita, o token não é salvo.
- O código de autorização retornado no callback não é impresso no terminal.
- Exige `HUB_RECEBE_MP_POC_AMBIENTE=teste` antes de enviar chamadas.
- Não envia `marketplace_fee`.
- Limita cobranças de teste a R$ 20,00.
- Não envia requisição à API sem `--executar` e sem `HUB_RECEBE_MP_POC_EXECUCAO_TESTE=autorizada`.
- Reembolso de teste exige `--confirmar-reembolso-teste`.
- O receptor local de webhook recusa assinatura inválida, segredo ausente, notificação com `live_mode=true` e notificação de outra aplicação quando o `application_id` está presente.
- Evidências gravadas removem tokens.
- Tokens OAuth ficam em `out/`, com permissão `0600`, e essa pasta é ignorada pelo Git.

A identificação da conta de teste usa a tag `test_user` ou o apelido iniciado por `TESTUSER` em `GET /users/me`. Se a conta de teste autorizada não apresentar nenhum desses sinais, o laboratório interrompe a operação. Nesse caso, o resultado deve ser revisado antes de qualquer liberação.

## Comandos

Requer Node.js 22.6 ou superior. Não há dependências externas.

```bash
cd experiments/mercadopago-recebe-poc
cp .env.example .env
npm test
npm run poc -- verificar-config
npm run poc -- spikes
npm run poc -- ajuda
```

Autorização OAuth:

```bash
npm run poc -- oauth:servidor
npm run poc -- oauth:url --conta=vendedor
```

Primeira order de teste, depois da autorização:

```bash
npm run poc -- conta --conta=vendedor --executar
npm run poc -- order:criar --conta=vendedor --email-conta-teste --executar
npm run poc -- order:consultar --conta=vendedor --id=<id da order> --executar
```

Receptor local de webhooks:

```bash
npm run poc -- webhook:servidor
```

Em outro terminal, simulação local com assinatura válida:

```bash
npm run poc -- webhook:simular --id=ORDTSTSIMULADO01
npm run poc -- webhook:simular --id=ORDTSTSIMULADO01 --assinatura-invalida
```

## Estado

O laboratório voltou a usar o OAuth centralizado com PKCE como fluxo principal.

Nenhuma credencial foi adicionada. Nenhum túnel foi instalado. Nenhuma chamada à API do Mercado Pago foi feita. Nenhuma cobrança foi realizada.

A simulação local de webhooks, repetida em 22/12/2026 com segredos fictícios, teve estes resultados:

| Envio | Resultado |
|---|---|
| Assinatura válida da aplicação principal | HTTP 200 |
| Assinatura inválida | HTTP 401 |
| Assinatura da segunda aplicação no endpoint da primeira | HTTP 401 |
| Assinatura da segunda aplicação no próprio endpoint | HTTP 200 |
| Assinatura válida com `live_mode=true` | HTTP 401 |
| Assinatura válida com `application_id` de outra aplicação | HTTP 401 |

O callback OAuth com `state` inválido e sem autorização pendente retornou HTTP 400.

A criação e a consulta de order com `--executar`, sem token OAuth salvo e com um Access Token fictício na variável histórica, foram bloqueadas antes de qualquer envio à API.

O `.env` temporário usado nessas simulações foi removido.
