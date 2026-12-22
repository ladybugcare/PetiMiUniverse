# Viabilidade do modelo de credenciais próprias por estabelecimento

**Situação:** documentação histórica. Em 22/12/2026, foi decidido seguir com **OAuth centralizado com PKCE desde o MVP**. A economia estimada do modelo de credenciais próprias não justificou a incerteza contratual nem a complexidade adicional de configuração para os clientes. **O modelo de credenciais próprias não será oferecido em produção.**

O texto abaixo preserva a investigação feita antes dessa decisão. As menções a decisão pendente registram a situação daquela revisão.

**Data da consulta:** 22/12/2026.

## Modelo proposto

Cada estabelecimento teria sua própria conta Mercado Pago e sua própria aplicação no Mercado Pago Developers, configurada para Checkout Pro com a API de Orders. O estabelecimento cadastraria no PetMi Recebe as credenciais dessa aplicação e configuraria as notificações conforme o guia do PetMi.

O dinheiro seria recebido diretamente na conta do estabelecimento. A Ladybug Labs não intermediaria o valor e não cobraria comissão.

A aplicação **PetMi Recebe**, já criada com Checkout Pro e API de Orders, representa nesse laboratório a aplicação própria de um estabelecimento.

## Conclusão da verificação

O modelo é **tecnicamente executável** com o Access Token da aplicação da própria conta: a documentação de criação de order do Checkout Pro autentica a requisição com o Access Token da aplicação, e a resposta informa o `user_id` do vendedor e o `application_id`.

A permissão contratual para um SaaS guardar e usar continuamente o Access Token da aplicação de cada estabelecimento **não está afirmada de forma expressa** nas fontes consultadas. Há trechos compatíveis com o uso de credenciais compartilhadas durante o desenvolvimento, e há trechos que direcionam o acesso a recursos de terceiros para o OAuth. Por isso, a decisão permanece pendente.

## Evidências que admitem credenciais de outra conta

### Termos e Condições para Desenvolvedores

Fonte: [Termos e Condições para Desenvolvedores do Mercado Pago](https://www.mercadopago.com.br/developers/pt/docs/resources/legal/terms-and-conditions), última modificação em 14/08/2024.

- Cláusula 1.3 define as Chaves de Acesso e inclui “aquelas compartilhadas por terceiros aos fins de realizar desenvolvimentos para essas contas”.
- Cláusula 1.5 define desenvolvedores como pessoas que utilizam ferramentas do Mercado Pago “em software próprio ou de terceiros”.
- Cláusula 6.1 trata do desenvolvedor que processa dados pessoais de um usuário do Mercado Pago que lhe permite acessar esses dados pela API. O usuário atua como controlador e o desenvolvedor como operador.

Esses trechos reconhecem desenvolvimento para contas de terceiros e chaves compartilhadas por terceiros. A cláusula 1.3 vincula o compartilhamento à finalidade de “realizar desenvolvimentos”. Ela não declara que o armazenamento contínuo dessas chaves por um SaaS em operação está autorizado.

### Compartilhamento de credenciais no painel

Fonte: [Credenciais](https://www.mercadopago.com.br/developers/pt/docs/your-integrations/credentials).

A seção “Compartilhar credenciais” diz: “Se outra pessoa ajudar você a integrar os produtos do Mercado Pago, é possível compartilhar com ela as credenciais da aplicação de forma segura.”

Outra versão da página, [Credenciais — SmartApps](https://www.mercadopago.com.br/developers/pt/docs/smartapps/resources/credentials), diz: “Se você estiver desenvolvendo para outra pessoa ou estiver recebendo ajuda durante a integração ou configuração de suas lojas, poderá compartilhar as credenciais de forma segura com outra conta do Mercado Pago.” Ela informa o limite de 10 compartilhamentos.

A página de boas práticas [Mantenha suas credenciais seguras](https://www.mercadopago.com.br/developers/pt/docs/yampi/best-practices/credentials-best-practices/secure-credentials) informa que o compartilhamento permite que outra conta do Mercado Pago veja e use as credenciais. A mesma página orienta: “Assim que a integração for concluída, remova quaisquer permissões de compartilhamento de credenciais que não sejam mais necessárias para garantir privacidade e segurança.”

O compartilhamento descrito é feito entre contas no painel do Mercado Pago. O modelo proposto prevê que o estabelecimento copie as credenciais para o formulário do PetMi Recebe. Esse caminho de cadastro manual não é o mecanismo de compartilhamento descrito nessas páginas.

### Módulos de plataformas de e-commerce

Fonte: [Testar pagamentos — PrestaShop](https://www.mercadopago.com.br/developers/pt/docs/prestashop/sales-processing/integration-test).

A documentação do módulo do Mercado Pago para PrestaShop orienta inserir `access_token` e `public_key` da conta de teste do vendedor nas configurações do módulo e, depois dos testes, substituir essas credenciais pelas credenciais reais da conta do vendedor.

A documentação da extensão para [Adobe Commerce](https://www.mercadopago.com.br/developers/pt/docs/adobe-commerce/configure-mp-extension) também orienta preencher Public Key e Access Token nos campos do módulo.

Esses exemplos mostram software de terceiros configurado com credenciais da conta que recebe o pagamento. Eles se referem a módulos instalados na loja do vendedor. Não constituem autorização expressa para um SaaS multiestabelecimento.

## Evidências que restringem ou direcionam para OAuth

### Credencial privada

A página [Credenciais](https://www.mercadopago.com.br/developers/pt/docs/your-integrations/credentials) descreve o Access Token de teste assim: “Chave privada utilizada no backend para autenticar as solicitações às APIs do Mercado Pago. Nunca deve ser compartilhada nem exposta no frontend.”

A frase trata de exposição e compartilhamento da chave privada. Lida junto com a seção de compartilhamento da mesma página, ela reforça a exigência de sigilo, sem resolver sozinha o uso por um SaaS autorizado pelo estabelecimento.

### OAuth para credenciais de terceiros

A página [Credenciais — Checkout API com Orders](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/resources/credentials) contém a seção “Use o OAuth para gerenciar credenciais de terceiros”. Ela descreve o OAuth como acesso às contas “sem que esse usuário precise compartilhar suas credenciais diretamente”.

A página [Mantenha suas credenciais seguras](https://www.mercadopago.com.br/developers/pt/docs/yampi/best-practices/credentials-best-practices/secure-credentials) repete essa orientação e diz que o OAuth permite solicitar acesso aos recursos dos vendedores “sem a necessidade das credenciais dos vendedores”.

### Fluxo indicado para acesso em nome de terceiros

Fonte: [Introdução ao OAuth](https://www.mercadopago.com.br/developers/pt/docs/security/oauth/introduction).

“Authorization code: fluxo baseado em redirecionamento e que deve ser usado quando se for usar as credenciais para acessar um recurso em nome de terceiros.”

A mesma página informa que o OAuth “se difere do processo do compartilhamento de credenciais”.

A expressão “deve ser usado” é a orientação mais direta encontrada para uma aplicação que acessa recursos em nome de terceiros. O PetMi Recebe acessaria a API para criar e consultar cobranças da conta de cada estabelecimento.

### Sigilo e restrições dos termos

- Cláusula 2.2: “Os Desenvolvedores deverão manter essas chaves sob sigilo e são responsáveis, a todo momento, pelo uso delas”.
- Cláusula 7.1: os desenvolvedores não poderão acessar, nem facilitar ou permitir a terceiros o uso ou o acesso à API, “de qualquer forma que não seja expressamente permitida”.
- Cláusula 7.2, item A: os desenvolvedores não poderão “Comercializar ou sublicenciar a API para o uso de e por terceiros. Portanto, não poderão criar um Aplicativo que funcione substancialmente da mesma forma que a API e oferecer seu uso para e por terceiros.”
- Cláusula 14 inclui as Chaves de Acesso entre as informações confidenciais.

A cláusula 7.2 A restringe a revenda ou o sublicenciamento da própria API. O PetMi Recebe é um serviço de cobrança que usa a API para pagamentos dos estabelecimentos. As fontes consultadas não esclarecem se esse serviço se enquadra nessa restrição.

## Resultado para a decisão

| Questão | Resultado |
|---|---|
| O Access Token da aplicação autentica a criação de order do Checkout Pro? | Sim, conforme a documentação de criação de order. |
| Os termos reconhecem chaves compartilhadas por terceiros? | Sim, na cláusula 1.3, com a finalidade de realizar desenvolvimentos para essas contas. |
| Existe recurso oficial para compartilhar credenciais com um desenvolvedor? | Sim, pelo painel, entre contas do Mercado Pago. A orientação recomenda remover o compartilhamento depois que a integração termina. |
| Há orientação para usar OAuth com credenciais de terceiros? | Sim. As páginas de credenciais indicam OAuth para gerenciar credenciais de terceiros, e a introdução ao OAuth diz que authorization code deve ser usado para acessar recurso em nome de terceiros. |
| Há autorização expressa para um SaaS armazenar continuamente o Access Token de cada estabelecimento? | Não foi localizada. |
| Há proibição expressa desse modelo específico de SaaS? | Não foi localizada uma proibição que cite esse modelo. As restrições e orientações acima impedem tratar o modelo como autorizado sem decisão. |

A proposta permanece **aguardando decisão**. Se for necessário confirmar a interpretação contratual, a confirmação deve ser solicitada ao Mercado Pago antes da adoção em produção.

O laboratório foi adaptado para permitir a avaliação técnica com o Access Token de teste da aplicação criada. Essa adaptação não aprova o modelo para o Hub.

## Fontes

- [Termos e Condições para Desenvolvedores](https://www.mercadopago.com.br/developers/pt/docs/resources/legal/terms-and-conditions)
- [Credenciais](https://www.mercadopago.com.br/developers/pt/docs/your-integrations/credentials)
- [Credenciais — Checkout API com Orders](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/resources/credentials)
- [Credenciais — SmartApps](https://www.mercadopago.com.br/developers/pt/docs/smartapps/resources/credentials)
- [Mantenha suas credenciais seguras](https://www.mercadopago.com.br/developers/pt/docs/yampi/best-practices/credentials-best-practices/secure-credentials)
- [Introdução ao OAuth](https://www.mercadopago.com.br/developers/pt/docs/security/oauth/introduction)
- [Obter Access Token](https://www.mercadopago.com.br/developers/pt/docs/security/oauth/creation)
- [Criar e configurar uma order de pagamento](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/create-order)
- [Testar pagamentos — PrestaShop](https://www.mercadopago.com.br/developers/pt/docs/prestashop/sales-processing/integration-test)
- [Configurar a extensão Mercado Pago — Adobe Commerce](https://www.mercadopago.com.br/developers/pt/docs/adobe-commerce/configure-mp-extension)
- [Webhooks do Checkout Pro com Orders](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/resources/notifications/webhooks)
