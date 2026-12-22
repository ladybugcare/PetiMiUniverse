# Endereço HTTPS do laboratório isolado

O OAuth centralizado com PKCE voltou a ser o fluxo principal do MVP. O Mercado Pago exige URL HTTPS estática para o redirecionamento OAuth. O receptor do laboratório escuta somente em `127.0.0.1`, na porta `8787`.

Um túnel publica esse receptor em HTTPS, sem abrir porta no roteador e sem usar o backend de staging ou de produção.

Nenhum túnel foi instalado ou configurado. Nenhuma ferramenta paga foi contratada e nenhum serviço remoto foi criado.

## Ferramentas encontradas neste computador

| Ferramenta | Situação |
|---|---|
| `cloudflared` | Não instalado. Não há pasta `~/.cloudflared`. |
| `ngrok` | Não instalado. Não há arquivo de configuração do ngrok. |
| Railway CLI | Disponível em `/opt/homebrew/bin/railway`. Nenhum serviço do laboratório foi criado. |
| Homebrew | Disponível em `/opt/homebrew/bin/brew`. Pode instalar o túnel escolhido. |

O domínio `petmi.app` usa os servidores DNS `ns11.domaincontrol.com` e `ns12.domaincontrol.com`. Ele não está delegado à Cloudflare.

## Comparação

| Alternativa | Custo | Endereço estável | Configuração | Isolamento | Avaliação |
|---|---|---|---|---|---|
| ngrok gratuito, com domínio de desenvolvimento | Gratuito, sem cartão | Sim. Cada conta gratuita recebe um domínio de desenvolvimento que não muda ao reiniciar | Conta gratuita, instalação local e authtoken | Publica somente a porta local 8787 enquanto o processo estiver aberto | **Recomendada** |
| Cloudflare Quick Tunnel | Gratuito, sem conta | Não. O endereço `trycloudflare.com` muda a cada início | Instalação local e um comando | Publica a porta local enquanto o processo estiver aberto | Exige atualizar a URL de redirecionamento no Mercado Pago a cada reinício |
| Cloudflare Tunnel nomeado | Gratuito | Sim, em domínio próprio | Conta Cloudflare e domínio com DNS na Cloudflare | Depende da configuração do domínio | Mais configuração. O domínio do projeto não usa DNS da Cloudflare |
| Serviço isolado no Railway | Pode consumir recursos da conta Railway | Sim, com domínio do serviço | Criar serviço remoto, publicar o laboratório e guardar tokens OAuth fora do computador | Risco de aproximar o laboratório do projeto que já hospeda a API de staging | Não recomendada. Criar serviço remoto depende de autorização e não é necessário para o laboratório local |

## Solução recomendada

**ngrok no plano gratuito**, usando o **domínio de desenvolvimento** atribuído à conta.

Motivos:

- O plano gratuito não exige cartão.
- O domínio de desenvolvimento é estático, no formato `https://<nome-atribuido>.ngrok-free.dev` ou `https://<nome-atribuido>.ngrok-free.app`.
- O mesmo endereço atende o callback OAuth e os webhooks, em caminhos diferentes.
- A conexão parte do computador para o ngrok, sem abrir porta de entrada na rede local.
- O laboratório continua local, com os tokens OAuth em `out/`, ignorado pelo Git.
- Não cria serviço no Railway e não usa os endereços de staging ou produção.

Limitação do plano gratuito: em acessos feitos pelo navegador, o ngrok pode mostrar a página “You are about to visit…”. O retorno OAuth acontece no navegador e pode passar por essa página. Antes de iniciar a autorização, abra o endereço público do túnel no mesmo navegador e clique em **Visit**. O ngrok informa que esse clique evita o aviso nesse domínio por 7 dias. Webhooks enviados pelo Mercado Pago são requisições `POST` e não recebem essa página.

O tráfego do callback passa pelo ngrok e contém o código de autorização. O código vale 10 minutos, é de uso único e a troca exige o `code_verifier` do PKCE, que permanece no computador. Encerre o túnel ao terminar os testes.

## URLs

Callback OAuth:

```text
https://<nome-atribuido>.ngrok-free.dev/oauth/callback
```

Recepção de webhooks de teste:

```text
https://<nome-atribuido>.ngrok-free.dev/webhooks/mercadopago
```

Destinos locais correspondentes:

```text
http://127.0.0.1:8787/oauth/callback
http://127.0.0.1:8787/webhooks/mercadopago
```

O laboratório recusa URL de redirecionamento que use HTTP, que aponte para Railway, `petmi.app` ou Vercel, ou que tenha caminho diferente de `/oauth/callback`.

## Instalar e iniciar o ngrok

Estas etapas são manuais e ainda não foram executadas.

1. Crie uma conta gratuita em [https://dashboard.ngrok.com/signup](https://dashboard.ngrok.com/signup).
2. Instale o programa:

   ```bash
   brew install --cask ngrok
   ```

3. No painel do ngrok, copie o comando de configuração do authtoken e execute-o no terminal. O token fica na configuração local do ngrok, fora deste repositório.
4. No painel, em **Domains**, anote o domínio de desenvolvimento atribuído.
5. Inicie o receptor do laboratório em um terminal:

   ```bash
   cd experiments/mercadopago-recebe-poc
   npm run poc -- oauth:servidor --executar
   ```

6. Em outro terminal, inicie o túnel para a porta 8787:

   ```bash
   ngrok http 8787 --url https://<nome-atribuido>.ngrok-free.dev
   ```

7. Abra `https://<nome-atribuido>.ngrok-free.dev/` no navegador que será usado no OAuth. Se aparecer o aviso do ngrok, clique em **Visit**. A página do laboratório informa que ele está em execução.

Encerre o túnel com Ctrl+C quando terminar os testes.

A configuração das URLs no Mercado Pago Developers está em [CONFIGURACAO_APLICACAO.md](./CONFIGURACAO_APLICACAO.md).

Não use o endereço do backend de staging nem o de produção para este laboratório.
