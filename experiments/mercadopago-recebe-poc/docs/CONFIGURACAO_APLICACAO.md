# Configuração da aplicação Mercado Pago do PetMi Recebe

A aplicação **PetMi Recebe** já foi criada no Mercado Pago Developers com **Checkout Pro** e **API de Orders**.

Decisão definitiva do MVP: **OAuth centralizado com PKCE S256**. A aplicação PetMi Recebe é a aplicação central, independente da aplicação do billing SaaS. Cada estabelecimento autoriza a própria conta, e o pagamento entra diretamente nessa conta, sem comissão da Ladybug Labs.

Nenhuma configuração adicional de OAuth ou webhook foi realizada até esta atualização.

Orders é a API prioritária. Durante a criação, a API de Preferences apresentou o aviso: “Esta API será descontinuada em breve”. Preferences fica apenas como referência histórica.

O modelo de credenciais próprias permanece somente como documentação histórica em [VIABILIDADE_CREDENCIAIS_PROPRIAS.md](./VIABILIDADE_CREDENCIAIS_PROPRIAS.md).

Este laboratório não altera a aplicação de billing e não usa as credenciais dela.

## 1. Ordem das ações manuais

1. Preparar o endereço HTTPS do laboratório conforme [TUNEL_HTTPS.md](./TUNEL_HTTPS.md). A solução recomendada é o ngrok gratuito, com o domínio de desenvolvimento atribuído à conta.
2. Configurar OAuth e PKCE na aplicação **PetMi Recebe**.
3. Configurar o webhook somente no modo teste da aplicação **PetMi Recebe**.
4. Conferir as contas de teste de vendedor e comprador.
5. Copiar as credenciais da aplicação PetMi Recebe para o `.env` do laboratório.
6. Fazer a primeira autorização OAuth com a conta de teste vendedora.
7. Criar e consultar a primeira order de teste.

Não altere a aplicação nem os webhooks do billing SaaS.

## 2. Configuração no Mercado Pago Developers

1. Abra [Mercado Pago Developers](https://www.mercadopago.com.br/developers/panel/app) e selecione a aplicação **PetMi Recebe**.
2. Confirme que o produto é **Checkout Pro** e que a API integrada é **Orders**.
3. Clique em **Editar aplicação**.
4. Em **Configurações avançadas**, no campo **URLs de redirecionamento**, cadastre:

   ```text
   https://<nome-atribuido>.ngrok-free.dev/oauth/callback
   ```

   Substitua `<nome-atribuido>.ngrok-free.dev` pelo domínio de desenvolvimento mostrado na conta gratuita do ngrok. Se o domínio terminar em `.ngrok-free.app`, use esse final.
5. Habilite **Usar o fluxo de código de autorização com o PKCE**.
6. Em **Permissões da aplicação**, mantenha habilitadas **leitura**, **escrita** e **acesso offline**.
7. Salve a aplicação.
8. Abra **Webhooks** e depois **Configurar notificações**.
9. Na **URL modo teste**, cadastre:

   ```text
   https://<nome-atribuido>.ngrok-free.dev/webhooks/mercadopago
   ```

10. Deixe a **URL modo produção** vazia.
11. Selecione os eventos **Order (Mercado Pago)** (`orders`), **Pagamentos** (`payment`), **Vinculação de aplicações** (`mp-connect`), **Chargebacks** e **Reclamações**, quando estiverem disponíveis.
12. Salve.

Não cadastre a URL `/api/public/mercadopago/webhook` do billing.

## 3. Credenciais e onde armazená-las

Copie os dados somente para `experiments/mercadopago-recebe-poc/.env`. Esse arquivo é ignorado pelo Git. Crie-o com:

```bash
cd experiments/mercadopago-recebe-poc
cp .env.example .env
```

| Dado | Onde encontrar | Variável do laboratório |
|---|---|---|
| Client ID | Aplicação `PetMi Recebe` → **Credenciais**. É o número da aplicação. | `HUB_RECEBE_MP_POC_CLIENT_ID` |
| Client secret | Aplicação `PetMi Recebe` → **Credenciais**, no ambiente **Teste**, se o painel separar os ambientes | `HUB_RECEBE_MP_POC_CLIENT_SECRET` |
| Número da aplicação | Dados da integração da aplicação `PetMi Recebe`. Deve ser igual ao Client ID. | `HUB_RECEBE_MP_POC_APPLICATION_ID` |
| URL de redirecionamento | A mesma URL cadastrada na aplicação | `HUB_RECEBE_MP_POC_REDIRECT_URI=https://<nome-atribuido>.ngrok-free.dev/oauth/callback` |
| URL de webhook de teste | A mesma URL cadastrada no modo teste | `HUB_RECEBE_MP_POC_WEBHOOK_URL=https://<nome-atribuido>.ngrok-free.dev/webhooks/mercadopago` |
| Assinatura secreta dos webhooks | Aplicação `PetMi Recebe` → **Webhooks** → **Configurar notificações** | `HUB_RECEBE_MP_POC_WEBHOOK_SECRET` |
| User ID da conta de teste vendedora | Aplicação `PetMi Recebe` → **Credenciais** → ambiente **Teste** → seção **Conta de teste** → **User ID**. Também aparece em **Contas de teste**. | `HUB_RECEBE_MP_POC_SELLER_USER_ID` |
| E-mail da conta compradora de teste | **Contas de teste**, conta do tipo comprador | `HUB_RECEBE_MP_POC_BUYER_TEST_EMAIL` |
| Confirmação do ambiente | Escreva `teste` | `HUB_RECEBE_MP_POC_AMBIENTE=teste` |
| Liberação das chamadas de teste | Escreva `autorizada` somente quando for executar as chamadas de teste | `HUB_RECEBE_MP_POC_EXECUCAO_TESTE=autorizada` |

Os tokens OAuth obtidos na autorização não são copiados para o `.env`. O laboratório os grava em `experiments/mercadopago-recebe-poc/out/oauth-vendedor.json`, arquivo ignorado pelo Git e com permissão restrita ao usuário local.

Deixe vazios `HUB_RECEBE_MP_POC_ACCESS_TOKEN` e `HUB_RECEBE_MP_POC_ACCESS_TOKEN_2`. Eles pertencem ao registro histórico de credenciais próprias e não são usados.

Não copie para o laboratório:

- `MERCADOPAGO_ACCESS_TOKEN`;
- `MERCADOPAGO_WEBHOOK_SECRET`;
- credenciais da aplicação de billing;
- credenciais de produção;
- dados de tutores.

A Public Key não é necessária para o fluxo servidor do Checkout Pro por Orders.

## 4. Contas de teste

Na aplicação `PetMi Recebe`, abra **Contas de teste**.

| Conta | Tipo | Uso |
|---|---|---|
| Vendedor de teste | Vendedor | Autorizar a aplicação PetMi Recebe no OAuth e receber o pagamento de teste |
| Comprador de teste | Comprador | Pagar o checkout de teste com conta Mercado Pago e fornecer o e-mail usado em `payer.email` |
| Segundo vendedor de teste | Vendedor | Somente depois, para o spike de isolamento entre contas, com `oauth:url --conta=vendedor2` |

Ao criar uma aplicação, o Mercado Pago gera automaticamente uma conta de teste. A tela **Credenciais**, no ambiente **Teste**, mostra o User ID, o usuário de teste, a senha e o código de verificação dessa conta.

Use a conta de teste vendedora para autorizar. Faça o login em uma janela anônima, para não autorizar com a conta real aberta no navegador.

Se o login da conta de teste pedir código de verificação, use o código de verificação mostrado nos dados dessa conta.

Os cartões de teste aparecem na aplicação, no ambiente **Teste**, no bloco **Cartão de teste**. Use os nomes de titular indicados ali para simular aprovação ou recusa.

O checkout como convidado é feito sem entrar na conta compradora.

## 5. Primeira autorização OAuth

Antes de começar, deixe em execução o receptor local e o túnel:

```bash
cd experiments/mercadopago-recebe-poc
npm run poc -- oauth:servidor --executar
```

Em outro terminal:

```bash
ngrok http 8787 --url https://<nome-atribuido>.ngrok-free.dev
```

Abra `https://<nome-atribuido>.ngrok-free.dev/` na janela anônima que será usada no OAuth. Se aparecer o aviso do ngrok, clique em **Visit**.

1. Gere a URL de autorização:

   ```bash
   cd experiments/mercadopago-recebe-poc
   npm run poc -- oauth:url --conta=vendedor
   ```

2. Abra a URL exibida em uma janela anônima.
3. Entre com o usuário e a senha da **conta de teste vendedora**.
4. Autorize a aplicação **PetMi Recebe**.
5. O Mercado Pago redireciona para `https://<nome-atribuido>.ngrok-free.dev/oauth/callback`.
6. Com o servidor iniciado com `--executar` e com `HUB_RECEBE_MP_POC_EXECUCAO_TESTE=autorizada`, o laboratório troca o código automaticamente, usando o `code_verifier` do PKCE e `test_token=true`.
7. O token só é salvo se a resposta tiver `live_mode=false` e se `GET /users/me` confirmar a conta de teste esperada.
8. Se a troca automática estiver desabilitada, copie a URL completa da barra de endereço e execute, dentro de 10 minutos:

   ```bash
   npm run poc -- oauth:trocar --url='<URL completa do retorno>' --executar
   ```

9. Confira a conta autorizada:

   ```bash
   npm run poc -- conta --conta=vendedor --executar
   npm run poc -- oauth:escopos --conta=vendedor
   ```

O resultado esperado é a conta de teste vendedora, `site_id` MLB, `live_mode=false` e escopo com `offline_access`.

## 6. Primeira order de teste

Somente depois da autorização OAuth concluída:

1. Simule a criação sem enviar:

   ```bash
   npm run poc -- order:criar --conta=vendedor --email-conta-teste
   ```

2. Crie a order de teste de R$ 5,00:

   ```bash
   npm run poc -- order:criar --conta=vendedor --email-conta-teste --executar
   ```

3. Anote o `id` da order e abra a `checkout_url` retornada.
4. Pague somente com a conta compradora de teste ou com cartão de teste.
5. Consulte a order:

   ```bash
   npm run poc -- order:consultar --conta=vendedor --id=<id da order> --executar
   ```

6. Confira `user_id` igual a `HUB_RECEBE_MP_POC_SELLER_USER_ID`, `application_id` igual à aplicação PetMi Recebe e ausência de comissão.

Antes de criar a order, o laboratório consulta `GET /users/me` com o token OAuth e interrompe a criação se a conta não for a conta de teste esperada.

Se Orders recusar a criação sem e-mail no spike correspondente, registre o resultado. Não exija e-mail no cadastro do tutor e não use e-mail fictício como solução de produção.

## 7. Limitações do ambiente de testes

- Operações no ambiente de teste não movimentam dinheiro real.
- A documentação de notificações informa que pagamentos de teste criados com credenciais de teste podem não enviar notificações. A conciliação dos pagamentos de teste depende de consulta autenticada.
- Comprador e vendedor precisam ser do mesmo país.
- O comprador não pode ser a mesma conta que recebe o pagamento.
- Contas de teste podem não reproduzir prazos reais de liberação do dinheiro.

## 8. Preparar e conferir o laboratório

```bash
cd experiments/mercadopago-recebe-poc
npm test
npm run poc -- verificar-config
```
