# Discovery — InfiniteTap no Petmi Recebe

**Status:** discovery concluído; MVP assistido implementado no código. Baixa automática segue bloqueada até prova S2S.  
**Data da revalidação:** 19/12/2026.  
**Escopo:** canal presencial InfiniteTap como capability adicional do provider InfinitePay, dentro do add-on Petmi Recebe. Distinto da assinatura SaaS Mercado Pago.  
**Fontes oficiais:** [Checkout Tap](https://www.infinitepay.io/checkout-tap), [Desenvolvedores](https://www.infinitepay.io/desenvolvedores), [Checkout Integrado](https://www.infinitepay.io/checkout-documentacao).

Este documento não altera código de produto. Serve de base para spikes e, depois, para o ADR de implementação.

Plano de fases: [HUB_RECEBE_INFINITETAP_IMPLEMENTATION_PLAN.md](./HUB_RECEBE_INFINITETAP_IMPLEMENTATION_PLAN.md).

## Veredito

O fluxo **desktop → QR HTTPS do PetMi → celular do estabelecimento → InfiniteTap** é viável para **iniciar** a cobrança presencial sem app nativo PetMi, PWA obrigatória ou wrapper.

A **baixa automática** do recebível **não** está sustentada pela documentação pública: o Tap só descreve retorno no cliente via `result_url`. O `payment_check` do Checkout Integrado **não** pode ser assumido como válido para Tap.

Se os spikes de confirmação falharem, o MVP responsável é **assistido**: o retorno do navegador atualiza o status visual, e o recebível só liquida após confirmação manual auditada. InfiniteTap entra no mesmo add-on e no mesmo pipeline financeiro (`intent → provider transaction → allocate`). Sem novo domínio financeiro.

```text
Caixa desktop → Payment Intent (infinite_tap) → QR HTTPS PetMi
  → celular do estabelecimento → InfiniteTap
  → result_url (sinal de UI)
  → confirmação segura OU confirmação manual auditada
  → hub_payment_provider_transactions → hub_post_payment
```

## Estado atual do Hub

O Recebe hoje é somente Checkout Integrado por link.

| Área | Evidência | Implicação para o Tap |
|------|-----------|------------------------|
| Canal único | `hub_payment_intents.channel` CHECK só `checkout_link` em `203_create_hub_recebe_payment_core.sql` | Novo canal exige migration |
| Provider | `backend/src/modules/hub/recebe/providers/types.ts` só cria link e faz `paymentCheck` | Interface precisa de capabilities |
| Confirmação | `recebeInbox.ts` exige `order_nsu` + `transaction_nsu` + `slug`; sempre chama `payment_check` | Verify atual do checkout não serve para Tap |
| Transação | `slug NOT NULL`; `capture_method` só `pix \| credit_card` | Tap não devolve `slug` documentado; débito não cabe no CHECK |
| Allocate | `recebeAllocateService.ts` cai em `pix` se o método vier vazio | Débito não pode usar esse fallback |
| Verify manual | `POST /api/hub/recebe/verify` pede `slug` e dispara `payment_check` | Confirmação assistida Tap precisa de caminho próprio |
| Concorrência | índice `uniq_hub_payment_intents_open_source` | Link e Tap não podem ficar abertos na mesma origem |
| Cancelamento | `cancelLocalRecebeIntent` não revoga o checkout no provedor | Cancelar QR/handoff não cancela venda já iniciada no app |
| UX Caixa | CTA Recebe em `RecebePaymentSidePanel`; o drawer de checkout só alerta link ativo | Aproximação deve entrar no painel Recebe, não criar tela nova |
| Realtime | Caixa não faz polling de pagamento Recebe; financeiro sem SSE/WebSocket | Desktop precisará de polling curto no MVP |
| Sessão | JWT Supabase no `localStorage` daquele browser | Celular que escaneia o QR não herda a sessão do desktop |
| Config | handle, API Key, validade do link; sem toggle de canal | Habilitação independente do canal presencial |

Crédito, débito e parcelas existem só no pagamento manual do caixa. No Recebe atual o tutor escolhe o meio no checkout InfinitePay.

## 1. Viabilidade técnica

| Pergunta | Resposta |
|----------|----------|
| Iniciar Tap a partir do Hub web? | **Viável.** Hub gera intent, mostra QR com URL HTTPS PetMi e token opaco; a página do celular monta `infinitepaydash://infinitetap-app?...` e abre o app. No Hub já aberto no celular, o mesmo deeplink pode abrir direto, sem QR. |
| Cross-device com o celular do estabelecimento? | **Viável.** O celular do caixa é a maquininha; o tutor aproxima cartão ou carteira. O tutor **não** escaneia esse QR. |
| Sem app nativo PetMi? | **Viável para iniciação**, desde o spike S4. Universal Link do domínio PetMi **não** abre o app InfinitePay, porque o PetMi não controla o associated domain da InfinitePay. |
| `result_url` HTTPS? | **Não documentado.** A doc exemplifica deeplink de app parceiro (`mypocapp://...`) e pede que o app de terceiros trate o retorno. |
| Webhook, consulta ou assinatura Tap? | **Não documentados.** |
| Reusar `payment_check` do Checkout? | **Não assumir.** A consulta oficial exige `slug` de fatura, ausente no retorno Tap documentado. |
| Atualizar o desktop? | **Viável com polling curto** no intent/handoff. SSE ou Realtime são melhoria, não pré-requisito. |
| Baixa automática? | **Inviável hoje** pela regra do próprio Recebe: webhook sem assinatura sempre passa por checagem independente; callback de navegador não é prova financeira. |

Deeplink documentado (exemplo oficial):

```text
infinitepaydash://infinitetap-app?amount=100&payment_method=credit&installments=1&order_id=3262&result_url=...&app_client_referrer=POCApp&handle=merchant_dev_4&doc_number=27346981000144&af_force_deeplink=true
```

`amount` é em centavos. `handle` e `doc_number` são opcionais e servem para checar se o app está na conta esperada.

## 2. Limitações documentadas

- Integrações públicas InfinitePay: Checkout Integrado e InfiniteTap. Sem SDK de maquininha física.
- Tap: débito ou crédito até 12x; valor mínimo R$ 1,00; parcela mínima R$ 1,00.
- FAQ: integração Tap não precisa de API Key; o modelo é “deeplink de um app para o outro”.
- Sucesso e falha chamam `result_url` com `order_id`, `nsu`, `aut`, `card_brand`, `handle`, `merchant_document`. Falha pode trazer `warning`.
- Checkout Integrado tem webhook, `redirect_url` HTTPS e `payment_check`. Esses mecanismos **não** aparecem na página do Tap.
- Pré-requisitos: app InfinitePay instalado, NFC, Android 11+, iOS com aceite Apple Tap to Pay na primeira venda.
- Expirar ou cancelar o QR no PetMi **não** cancela uma transação já iniciada no app, no mesmo espírito do cancelamento local do link.

## 3. Spikes reais

Fazer com conta InfinitePay real. Não há sandbox oficial (mesmo limite do runbook do Checkout). Contatos: `parcerias@cloudwalk.io` e `ajuda@infinitepay.io`.

**Gate:** se S2 e S3 não entregarem prova independente, o MVP não promete liquidação automática. Callback de navegador continua sendo só sinal de UI.

**Dono sugerido:** engenharia Hub, com evidência gravada (vídeo curto + payload redigido, sem secrets).

### Protocolo comum

1. Conta InfinitePay da clínica de piloto, app instalado e logado, NFC ligado.
2. Valor de teste: R$ 1,00 (mínimo documentado). Estornar no app depois, se a InfinitePay permitir.
3. Página de spike mínima em HTTPS (pode ser staging Hub ou página temporária). Não colocar API Key, JWT nem handle secreto no QR.
4. Registrar: aparelho, SO, browser/câmera, URL de ida, URL de volta, query params, horário, resultado do pagamento no app.
5. Não liquidar recebível nesses spikes.

### S1 — `result_url` HTTPS

- **Procedimento:** abrir o deeplink Tap com `result_url=https://<host>/spike/tap-return?handoff=<id>`. Pagar R$ 1,00. Repetir com falha simulada (cancelar no app, se possível).
- **Passa:** o app abre o navegador na URL HTTPS e devolve os query params documentados.
- **Falha:** o app só chama custom scheme, ignora HTTPS ou volta sem params.
- **Impacto:** se falhar, a bridge precisa de `result_url` próprio (custom scheme ou página intermediária) e o retorno visual fica mais frágil no Hub web.

### S2 — `payment_check` com NSU do Tap

- **Procedimento:** após um Tap pago, chamar `POST https://api.checkout.infinitepay.io/payment_check` com handle + API Key da clínica e combinações: `order_nsu`+`transaction_nsu=nsu` sem `slug`; `slug` vazio; `slug` sintético.
- **Passa:** alguma combinação oficialmente aceita devolve `paid: true` e valor conferível.
- **Falha / hipótese padrão:** API recusa ou `paid: false` sem `slug` de fatura.
- **Impacto:** se falhar, o caminho atual de inbox/verify do Checkout **não** confirma Tap.

### S3 — confirmação independente junto à InfinitePay

- **Procedimento:** enviar a pergunta do anexo deste documento e guardar a resposta escrita.
- **Passa:** existe consulta, webhook ou assinatura documentada para Tap, com contrato utilizável pelo backend.
- **Falha:** a InfinitePay confirma que só há retorno no cliente.
- **Impacto:** passa → P1 de baixa automática; falha → MVP assistido obrigatório.

### S4 — matriz de abertura QR → HTTPS → deeplink

Aparelhos mínimos:

| ID | Aparelho | Leitor do QR | Browser da bridge |
|----|----------|--------------|-------------------|
| A | iPhone, iOS atual do piloto | Câmera nativa | Safari |
| B | Android 11+, NFC | Câmera nativa | Chrome |
| C | iPhone | Hub aberto no Safari | Safari |
| D | Android | Hub aberto no Chrome | Chrome |

- **Passa:** em A e B o QR HTTPS abre a página PetMi e, com toque ou redirect permitido, o app InfinitePay com valor/meio/parcelas. Em C e D o botão direto abre o app sem QR.
- **Falha:** câmera do iOS recusa, o scheme não dispara a partir da página HTTPS, ou o app não recebe os params.
- **Nota:** QR com `infinitepaydash://` puro tende a falhar na câmera do iOS. O QR do produto deve ser HTTPS PetMi.
- **Impacto:** se S4 falhar na matriz do piloto, reavaliar PWA, wrapper nativo ou fluxo só no celular já logado no Hub.

### S5 — retorno ao Hub depois do pagamento

- **Procedimento:** depois do Tap, observar se o operador volta sozinho ao Hub/browser e se o desktop (outra sessão) consegue ver mudança de estado só com polling do handoff.
- **Passa:** o celular volta a uma URL PetMi utilizável; o desktop atualiza em até alguns segundos com polling.
- **Falha:** o operador fica preso no app/comprovante; o celular precisa de fallback manual “Voltar ao Hub”.
- **Impacto:** UX do celular e necessidade de o desktop não depender do retorno.

### S6 — `handle` e `doc_number`

- **Procedimento:** iniciar Tap com handle/documento da clínica; repetir com o app logado em outra conta InfinitePay.
- **Passa:** o app bloqueia ou avisa de forma clara quando a conta não bate.
- **Falha / incerto:** params ignorados.
- **Impacto:** se ignorados, a UI precisa de aviso operacional e a confirmação assistida deve conferir `handle`/`merchant_document` do retorno, sem tratar isso como prova de pagamento.

### S7 — débito

- **Procedimento:** Tap débito de R$ 1,00. Registrar retorno e extrato/app.
- **Passa:** pagamento aprovado, `nsu` presente, valor conferível, sem parcelas indevidas.
- **Falha:** débito não inicia, retorno incompleto, ou valor divergente.
- **Impacto:** ledger precisa mapear `debit_card`; o allocate atual não pode cair em `pix`.

### S8 — celular sem sessão Hub

- **Procedimento:** desktop logado gera handoff; celular sem login abre o QR; depois repetir com login do mesmo operador e de outro usuário da mesma clínica.
- **Passa (recomendado):** sem sessão, o celular pede login; com sessão autorizada, claim único funciona; segundo aparelho no mesmo token é recusado.
- **Falha:** token sozinho inicia Tap sem autorização, ou o login no celular quebra o fluxo de forma inaceitável no piloto.
- **Impacto:** define se o MVP exige login no aparelho da maquininha.

### Pergunta formal à InfinitePay (S3)

Texto sugerido:

> Somos o PetMi Hub, sistema web de gestão para clínicas e pet shops. Já integramos o Checkout Integrado InfinitePay. Queremos integrar o InfiniteTap em fluxo web cross-device: o operador usa o computador, o celular do estabelecimento abre o deeplink InfiniteTap e o tutor paga por aproximação.
>
> Precisamos confirmar, por escrito:
> 1. `result_url` aceita URL HTTPS de aplicação web, ou só custom URL scheme de app nativo?
> 2. Existe webhook, consulta server-to-server ou assinatura do retorno do InfiniteTap?
> 3. O endpoint `POST /payment_check` do Checkout Integrado confirma transação InfiniteTap? Quais campos são obrigatórios (`slug` de fatura é necessário)?
> 4. Existe identificador de fatura/`slug` no Tap equivalente ao Checkout?
> 5. `handle` e `doc_number` bloqueiam a venda se o app estiver em outra conta?
> 6. Há sandbox ou conta de teste para InfiniteTap?
>
> Sem um mecanismo independente de confirmação, não faremos baixa automática no nosso financeiro.

## 4. Impactos na arquitetura atual

Manter o pipeline do ADR: intent → provider transaction → allocate. Sem novo add-on.

- Migration: `channel` incluir `infinite_tap`; `slug` da txn deixar de ser obrigatório para Tap, ou gravar identificador sintético só se o spike provar que isso não finge fatura de checkout; `capture_method` incluir `debit_card`; allocate mapear débito para `debit_card`, nunca para o fallback `pix`.
- Intent Tap **não** chama `POST /links`. Persiste snapshot de valor, meio, parcelas, `order_nsu`, handle e documento.
- Handoff: token opaco, hash, TTL curto, `claimed_at`, clínica, unidade, intent e operador criador. QR nunca carrega JWT, API Key nem o deeplink InfinitePay como prova.
- A UI Tap observa txn/allocate e o estado do handoff. O intent de checkout hoje permanece `open` mesmo depois de pago.
- `TutorPaymentProvider` ganha capabilities (`checkout_link`, `infinite_tap`) e factory de deeplink. `paymentCheck` continua exclusivo do Checkout até spike positivo.
- Config: `infinite_tap_enabled` independente do link; `doc_number` quando a clínica informar. API Key continua necessária só para o canal link.
- Confirmação assistida **não** reutiliza `POST /recebe/verify` como está.
- Inbox pode ganhar source `tap_return` como sinal fraco. Allocate só depois de confirmação segura ou manual auditada.
- Settle manual já exige reconhecer intent ativo; o mesmo aviso deve cobrir Tap em andamento.
- Realtime: polling de 2–3 s enquanto o painel Tap estiver aberto. Sem SSE no MVP.

Auth no segundo aparelho:

- Desktop autenticado cria o handoff.
- QR leva só o token opaco.
- Celular precisa de sessão Hub do operador autorizado, ou de login antes do claim. O token sozinho não substitui autorização.
- Claim único, curto, amarrado a clínica, unidade e intent.
- Token roubado pode no máximo tentar iniciar a cobrança; não liquida recebível.

## 5. Riscos financeiros

| Risco | Mitigação |
|-------|-----------|
| Query string do retorno é forjável | Não liquidar só com `nsu`/`aut` do navegador |
| Confirmação manual falsa | Operador com `hub.recebe.create` ou `resolve`; evidência NSU/AUT/comprovante; valor conferido; auditoria |
| Dupla baixa (Tap + caixa, Tap + link, dois celulares) | Claim único, um intent aberto por origem, aviso no settle manual, exception se houver pagamento posterior |
| Pagamento no app depois do QR expirar ou cancelar | Handoff PetMi expira; venda no provedor pode seguir; tratar como `needs_review` |
| Divergência de valor, meio ou parcelas | Snapshot no intent; exception, sem settle silencioso |
| Débito lançado como Pix | Remover fallback `pix` para Tap; mapear `debit_card` |
| Conta InfinitePay errada no celular | Enviar `handle`/`doc_number`; conferir retorno; aviso na UI |
| `result_url` HTTPS falhar e o cartão ter sido cobrado | Estado “aguardando confirmação”; nunca baixa silenciosa |
| Reusar verify do checkout no Tap | Caminho assistido próprio; não chamar `payment_check` sem spike positivo |

## 6. Proposta de UX

Não criar tela nova. Estender o fluxo Recebe já usado no Caixa (`RecebePaymentSidePanel` no day board, ficha e pronto-para-envio). O drawer de checkout continua sendo baixa manual e deve avisar Tap em andamento, como já faz com link ativo.

1. CTA **Aproximação** só com add-on ativo, InfinitePay pronta e canal Tap ligado.
2. Operador define valor até o saldo, débito ou crédito, e parcelas no crédito. Valor mínimo R$ 1,00.
3. Desktop: QR temporário, valor, meio, status e cancelamento **somente do handoff PetMi**, com aviso de que isso não desfaz cobrança já aberta no app.
4. Mobile com Hub aberto: botão **Abrir InfinitePay**, sem QR.
5. Estados: aguardando leitura, app aberto, aguardando aproximação, retorno recebido, aguardando confirmação, pago, falhou, expirou.
6. MVP assistido: CTA **Confirmar pagamento** com NSU/AUT pré-preenchidos quando existirem. Sem confirmação, a tela não marca o recebível como pago.
7. Configurações em Petmi Recebe: toggle independente do canal presencial e pré-requisitos (app, NFC, conta da clínica).

## 7. Escopo de MVP

**Dentro**

- Canal `infinite_tap` no mesmo add-on e provider.
- Intent, snapshot, handoff, QR desktop e abertura direta no mobile.
- Bridge HTTPS que valida o claim e abre o deeplink.
- Polling do desktop.
- Confirmação assistida auditada antes de criar txn e alocar, se S2/S3 falharem.
- Toggle de canal, isolamento de clínica/unidade, timeout, reuso, concorrência e divergência.

**Fora**

- Baixa automática só com callback do navegador.
- Assumir `payment_check` para Tap.
- App nativo, PWA obrigatória ou wrapper, salvo se S4/S5 falharem na matriz do piloto.
- Maquininha física InfinitePay, Mercado Pago, split ou novo add-on.
- Cancelamento remoto da venda no app InfinitePay.
- SSE/Realtime no MVP.

**P1**, só com S2 ou S3 positivos: confirmação S2S e allocate automático no mesmo inbox do Recebe.

## 8. Critérios de aceite

**Discovery aceito quando**

- As seções deste documento estiverem respondidas com evidência de código e da doc oficial.
- Spikes S1–S8 tiverem dono, procedimento e critério de passa/falha.
- Estiver explícito que ausência de S2S implica MVP assistido.

**MVP futuro aceito quando**

- QR contiver só HTTPS PetMi com token opaco; nenhum secret.
- Token tiver TTL, claim único e escopo de clínica/unidade/intent; leitura concorrente falhar.
- Bridge exigir operador autorizado e abrir Tap com o snapshot.
- Hub no celular abrir Tap sem QR.
- Desktop atualizar status por polling, sem refresh manual.
- Nenhuma baixa ocorrer só com query string do retorno.
- Confirmação assistida gravar auditoria e só então criar txn e alocar.
- Divergência, intent cancelado/expirado com pagamento tardio, e baixa manual concorrente gerarem exception, sem settle silencioso.
- Débito não cair no fallback `pix`.
- Desligar o canal Tap não quebrar o Checkout Integrado.
- Resultado dos spikes ficar no runbook.

## 9. Complexidade relativa ao Checkout Integrado

| Fatia | Relativo ao Checkout já entregue |
|-------|----------------------------------|
| Iniciação (intent, QR, bridge, deeplink) | 0,4–0,6x — não chama `/links`, mas adiciona handoff cross-device e auth no segundo aparelho |
| UX Caixa e settings | ~0,3x |
| Confirmação assistida e auditoria | ~0,4x — não reutilizar o verify que depende de `slug` + `payment_check` |
| Auto-confirmação segura | Bloqueada até S2/S3; se existir S2S, 0,5–0,8x extra |
| MVP assistido completo | 0,8–1,1x |

A incerteza maior é a prova financeira, não o QR.

## Sequência recomendada

1. Spike pack S1–S8 com pagamento real de valor baixo e pergunta formal à InfinitePay.
2. Se não houver S2S: implementar MVP assistido, em fatia de produto, sem misturar deploy e regressão completa.
3. Se houver S2S: desenhar P1 de baixa automática no inbox atual.
4. Só depois, E2E filtrado e piloto.

## Registro dos spikes

Preencher depois da execução. Não marcar passa/falha sem evidência.

| Spike | Data | Aparelho / conta | Resultado | Evidência |
|-------|------|------------------|-----------|-----------|
| S1 result_url HTTPS | 20/12/2026 | Produção, estabelecimento do Giovanni | parcial | O pagamento foi aprovado e o NSU apareceu na tela de retorno do PetMi Hub. A API de produção não recebeu `POST /api/hub/recebe/tap/handoffs/return`, então o retorno exibido não foi persistido. |
| S2 payment_check Tap | | | pendente | |
| S3 resposta InfinitePay | | | pendente | |
| S4 matriz QR/deeplink | 20/12/2026 | Produção, estabelecimento do Giovanni | parcial | O QR foi gerado (`POST /api/hub/recebe/tap/intents` 201 às 20:46) e o celular fez o claim (`POST /api/hub/recebe/tap/handoffs/claim` 200 às 20:47). A matriz completa de iOS e Android não foi registrada. |
| S5 retorno ao Hub | 20/12/2026 | Produção, estabelecimento do Giovanni | parcial | O celular voltou à tela do Hub e mostrou o NSU. O desktop consultou o intent até 21:05, sem chamada de confirmação. O preenchimento do campo de confirmação não ocorreu, porque o retorno não chegou à API. |
| S6 handle/doc_number | | | pendente | |
| S7 débito | | | pendente | |
| S8 sessão no celular | 20/12/2026 | Produção, estabelecimento do Giovanni | observado | O celular precisou estar autenticado no Hub. Houve `POST /auth/login` 200 às 20:47, dois segundos antes do claim. Antes disso, às 20:43, claim sem autenticação respondeu 401. |

**Decisão após spikes:** MVP assistido. A baixa automática continua fora, porque não há prova server-to-server do Tap.  
**Responsável:**  
**Observações:** teste real em produção em 20/12/2026, com o InfiniteTap habilitado somente para o estabelecimento do Giovanni. A API de produção estava no commit `ee381fa7`.

## Teste real em produção — 20/12/2026

O teste foi feito no estabelecimento do Giovanni. O pagamento por aproximação foi aprovado, e o NSU foi exibido na tela do PetMi Hub depois do retorno da InfinitePay.

### O que o teste validou

- A criação da cobrança por aproximação respondeu 201 às 20:46, no intent `94dcb6fa-8e66-4d8d-b045-84e6e2b81510`.
- O celular entrou no Hub às 20:47 e o claim do QR respondeu 200 às 20:47.
- O pagamento foi aprovado na InfinitePay.
- A tela de retorno do Hub exibiu o NSU recebido na URL.
- O retorno não lançou o pagamento. Não houve `POST /api/hub/recebe/tap/intents/:id/confirm`.
- O desktop continuou consultando `GET /api/hub/recebe/tap/intents/94dcb6fa-8e66-4d8d-b045-84e6e2b81510` até 21:05.

### O que permanece pendente

- `POST /api/hub/recebe/tap/handoffs/return` não aparece nos logs da API de produção. O NSU mostrado na tela de retorno não foi gravado em `hub_payment_tap_handoffs.return_payload`.
- Por isso o polling do desktop não tinha NSU nem AUT persistidos para preencher o formulário **Confirmar e lançar**.
- A lista exata de parâmetros devolvidos pela InfinitePay neste pagamento não ficou registrada no servidor. A tela de retorno lê `nsu` da URL e mostra esse valor. Os demais campos previstos no código são `order_id`, `aut`, `card_brand`, `handle`, `merchant_document` e `warning`.
- Valor, meio de pagamento e parcelas não fazem parte dos parâmetros de retorno tratados pelo código. Eles existem no snapshot da cobrança criada pelo Hub.
- S2, S3, S6 e S7 continuam sem evidência.
- A confirmação manual e a baixa financeira deste pagamento não foram executadas nos logs observados.

### NSU e campo de confirmação

A página `/hub/recebe/tap/retorno` mostra `NSU` a partir do parâmetro da URL. Ela só envia o retorno à API quando encontra a clínica da sessão e o identificador do handoff. O identificador vem de `handoff` na URL ou de `sessionStorage`.

O painel do caixa preenche os campos NSU e AUT somente com `handoff.return_payload`, devolvido por `GET /api/hub/recebe/tap/intents/:id`. Como o retorno não foi persistido, o campo permaneceu vazio. Depois de atualizar a página ou reabrir o painel, o NSU exibido apenas na URL do celular continua indisponível para o formulário.

A gravação do retorno também exige usuário autenticado, a mesma clínica e, quando houver, o mesmo usuário que fez o claim. O handoff precisa estar `claimed` ou `returned`.

### Autenticação no celular

As rotas `/hub/recebe/tap/:token` e `/hub/recebe/tap/retorno` ficam dentro de `HubProtectedRoute`. As APIs de claim e retorno exigem autenticação e `hub.recebe.create`.

A arquitetura de autorização temporária pelo token opaco foi aprovada. A implementação local da Fase 1 está descrita abaixo e ainda não foi publicada.

## Implementação local — Fase 1: handoff público e persistência do retorno

Decisões implementadas no código local:

- As páginas `/hub/recebe/tap/:token` e `/hub/recebe/tap/retorno` ficaram fora do login do Hub.
- As APIs públicas ficam em `/api/public/recebe/tap/handoffs/preview`, `/claim` e `/return`, com o limite de requisições das rotas públicas do Recebe.
- Abrir a página do QR apenas consulta valor, meio e parcelas. O token só é consumido quando o usuário toca em **Abrir InfinitePay**.
- O claim continua atômico, de `pending` para `claimed`. O aparelho guarda uma chave local, e o servidor guarda somente o hash dessa chave. O mesmo aparelho recupera o link depois de recarregar. Outro aparelho recebe “QR InfiniteTap já foi usado”.
- A clínica precisa continuar com o add-on ativo, o kill switch do ambiente ligado e a aproximação habilitada na própria clínica.
- A URL de retorno dos novos claims inclui o identificador do handoff e uma credencial opaca `rt`, derivada para aquele handoff e válida por 24 horas. Essa credencial não abre nem consome o QR.
- Handoffs já emitidos em produção, cuja URL de retorno contém apenas o identificador do handoff, continuam aceitos para registrar o retorno quando o handoff já foi usado.
- O retorno grava `order_id`, `nsu`, `aut`, `card_brand`, `handle`, `merchant_document`, `warning` e, se vierem, `amount`, `payment_method` e `installments`.
- Repetir o mesmo retorno não cria novo evento. Se um retorno posterior trouxer valor diferente, o primeiro valor permanece e a divergência fica registrada para auditoria.
- A consulta autenticada do caixa remove os metadados internos e mascara o documento do estabelecimento.
- A tela do celular só informa que o retorno foi registrado depois da confirmação da API. Em caso de falha, oferece **Tentar enviar novamente**.
- O caixa preenche NSU e AUT a partir do retorno persistido e não substitui um campo alterado pelo operador. A confirmação continua manual e autenticada.
- O retorno público não cria transação e não aloca pagamento.

Compatibilidade: não há migration nova na Fase 1. As credenciais e o vínculo do aparelho ficam como metadados internos em `hub_payment_tap_handoffs.return_payload`.

Ainda pendente de homologação: repetir o pagamento real no estabelecimento do Giovanni depois da publicação e conferir se o NSU persistido aparece no campo de confirmação do caixa. A publicação e qualquer alteração de flag dependem de autorização.

### Gaps financeiros identificados na auditoria anterior

- A confirmação tratava um NSU já registrado na clínica como repetição, sem conferir se ele pertencia à mesma cobrança.
- Repetir a confirmação de uma transação sem alocação devolvia a transação existente e não tentava alocar de novo.
- **Tentar alocar**, na resolução de pendência, chamava a alocação sem o meio de pagamento.
- A tela enviava na confirmação o valor, o meio e as parcelas copiados da própria cobrança.
- Pagamento tardio depois de cancelamento ou expiração não tinha caminho na tela.
- Depois da confirmação, o intent continuava aberto até expirar.
- A criação não conferia se os recebíveis pertenciam à comanda.
- O cancelamento genérico não cancelava os handoffs do Tap.

## Implementação local — Fase 2: integridade financeira

- NSU já registrado em outra cobrança da mesma clínica é recusado com `TAP_NSU_COLLISION` e gera pendência `nsu_collision`. A cobrança atual não é apresentada como lançada.
- Repetir o NSU da mesma cobrança devolve o resultado já alocado. Se a transação ficou `unallocated` ou `partially_allocated`, a confirmação tenta alocar novamente com o meio gravado na transação. Transação em `needs_review` continua em revisão.
- **Tentar alocar** usa o meio gravado na transação ou, no Tap, o meio do snapshot da cobrança. Se o meio não puder ser identificado, a pendência permanece aberta e não é lançada como Pix.
- A criação do Tap e do checkout por link recusa recebível que não pertence à comanda. No lote, o recebível precisa constar nos itens do lote.
- A confirmação exige valor, meio e parcelas informados a partir do comprovante. A tela mostra os dados esperados da cobrança como referência e não os envia como se fossem os dados do comprovante.
- Divergência de valor, meio, parcelas, NSU, AUT, conta ou documento, aviso do retorno e retornos conflitantes seguem para revisão, sem alocação.
- Cobrança cancelada, expirada ou substituída pode ser reaberta no painel para confirmação tardia, que gera revisão.
- Depois da confirmação e da alocação concluída, o intent passa para `completed`.
- Nova cobrança por Tap ou link é bloqueada enquanto a mesma origem tiver pagamento confirmado sem alocação, em revisão ou com estorno externo pendente.
- O cancelamento genérico de um intent Tap também cancela seus handoffs e recusa o cancelamento quando já existe pagamento confirmado.
- O caixa pode registrar um estorno feito no aplicativo InfinitePay. O registro marca a transação como `refund_reported` e abre a pendência `external_refund`, tratada pelas ações já existentes no Financeiro.

Migration necessária antes da publicação desta fase: `backend/database_migrations/petimi_hub/224_hub_recebe_tap_intent_completed.sql`, que acrescenta o status `completed`. Ela não foi aplicada.

A baixa continua dependente de **Confirmar e lançar**, por usuário autenticado. O retorno do navegador não liquida pagamento.

## Implementação local — Fase 3: recuperação operacional e testes

- Reabrir o painel não gera outro QR e não invalida o QR exibido em outra aba.
- O caixa pode usar **Gerar novo QR** quando o QR ainda está pendente ou expirou antes do uso. Se o QR anterior ainda estiver pendente, a tela pede confirmação antes de invalidá-lo.
- A regeneração envia o identificador do QR que a tela conhece. Se outra aba já trocou esse QR, a solicitação é recusada com `TAP_HANDOFF_CHANGED`.
- Depois que o celular iniciou a cobrança, a regeneração é recusada, inclusive se o handoff tiver sido cancelado depois do uso.
- A página do celular não faz claim ao abrir. Recarregar depois do uso permite ao mesmo aparelho abrir o InfinitePay novamente pelo botão.
- Se o pagamento ocorreu e o retorno não chegou, o painel orienta informar o NSU manualmente a partir do comprovante.
- O smoke `apps/hub-web/e2e/recebe-tap-smoke.spec.ts` usa respostas simuladas e não realiza cobrança real.

### Resultados dos testes locais

| Verificação | Resultado |
|-------------|-----------|
| Jest de `backend/src/modules/hub/recebe/__tests__` | 14 suítes, 62 testes, aprovados |
| Playwright `playwright.recebe-tap.config.ts`, incluindo `recebe-smoke` e `recebe-tap-smoke` | 5 testes, aprovados |
| Build do Hub | aprovado |
| Vitest de `packages/hub-ui/src/pages/finance` | 214 aprovados e 2 falhas em `comandaListPreview.test.ts`, arquivo que não foi alterado nesta implementação |

### Pendências

- A migration `224_hub_recebe_tap_intent_completed.sql` precisa ser aplicada antes de publicar a Fase 2.
- Nenhuma alteração foi publicada em produção. Flags e configurações de estabelecimentos não foram alteradas.
- A homologação com pagamento real no estabelecimento do Giovanni continua pendente.
- S2, S3, S6 e S7 continuam sem evidência de produção.
- O estorno externo registrado pelo caixa abre a pendência existente. A regularização do lançamento financeiro segue as ações de resolução dessa pendência.

## Hardening local antes da publicação

### Integridade financeira

- As pendências são classificadas em falha técnica de alocação, divergência financeira, colisão de NSU e estorno externo.
- **Tentar alocar** fica disponível somente para falha técnica de alocação. Divergência, colisão de NSU e estorno externo são recusados pelo backend com `RECEBE_DIVERGENCE_NOT_ALLOCATABLE`, `RECEBE_NSU_COLLISION_NOT_ALLOCATABLE` e `RECEBE_REFUND_NOT_ALLOCATABLE`.
- Uma falha técnica não é alocada enquanto a mesma transação tiver divergência, colisão ou estorno em aberto (`RECEBE_OPEN_DIVERGENCE`). A repetição de **Confirmar e lançar** para o mesmo NSU segue a mesma regra.
- Cobrança Tap cujo celular já abriu o InfinitePay e que terminou sem transação confirmada bloqueia nova cobrança Tap, novo link e baixa manual (`RECEBE_TAP_PAYMENT_UNCONFIRMED`). O operador libera a cobrança confirmando o pagamento pelo NSU ou usando **Registrar que não houve pagamento**, com descrição da conferência.
- A migration `225_hub_recebe_tap_concurrency_guards.sql` aplica esses bloqueios no banco, com locks consultivos por origem e por recebível. Ela cobre concorrência entre Tap, link por lote que compartilha recebível e baixa manual, inclusive pelo lançamento direto no recebível. A alocação legítima da transação InfinitePay continua permitida pela chave de idempotência da alocação.
- Link de pagamento aberto mantém o comportamento anterior na baixa manual da comanda, que substitui o link. Pagamento tardio nesse link continua indo para revisão.

### Segurança

- Handoffs antigos sem credencial `rt` aceitam o retorno pelo identificador do handoff somente se já tiverem sido usados no celular, se tiverem sido criados até `HUB_RECEBE_TAP_LEGACY_RETURN_UNTIL` (padrão: 31/12/2026 23:59:59 UTC) e dentro de 24 horas após o uso. Depois disso, o caixa informa o NSU manualmente.
- O claim autenticado antigo passa a gravar a credencial de retorno e a incluí-la na URL de retorno. Novos handoffs exigem `rt`.
- O identificador do handoff é UUID v4. A credencial `rt` é HMAC-SHA256 de 256 bits, válida por 24 horas, e não permite claim.
- O Sentry do Hub e da API remove o token do QR, o identificador do handoff e a credencial `rt` das URLs, além de campos de token, chave do dispositivo, credencial, autorização, cookie e documento do recebedor.

### Migrations e ordem de publicação

1. Aplicar `224_hub_recebe_tap_intent_completed.sql`.
2. Aplicar `225_hub_recebe_tap_concurrency_guards.sql`.
3. Aplicar `226_hub_recebe_tap_function_privileges.sql`. Ela revoga EXECUTE das oito funções da 225 para PUBLIC, anon e authenticated e preserva service_role e o proprietário postgres.
4. Publicar a API pelo SHA do Git.
5. Publicar o Hub.
6. Regularizar a cobrança Tap aberta da Família Matilha antes de novas cobranças nessa comanda.

### Verificar pagamento do link

O botão **Verificar pagamento** do painel unificado consulta `GET /api/hub/recebe/intents` e ignora o cache de GET do navegador, que guarda respostas por 30 segundos. A API devolve a situação persistida no Hub: o status do intent e `payment_state`, calculado a partir das transações gravadas em `hub_payment_provider_transactions`.

O pagamento por link não muda o status do intent para `completed`. Um link pago pode continuar com status `open` ou `expired`, e a transação alocada é o registro do pagamento.

Essa consulta não chama a reconciliação existente com a InfinitePay. A reconciliação usa `payment_check` e exige `order_nsu`, `transaction_nsu` e `slug`, dados recebidos pelo webhook ou informados na verificação manual `POST /api/hub/recebe/verify`. Enquanto o webhook não gravar a transação, **Verificar pagamento** continua mostrando o estado ainda persistido no Hub. A consulta não gera outro link. Falha de comunicação aparece como erro e não é apresentada como pagamento pendente.

Rollback: voltar o Hub e a API para o SHA anterior; remover os triggers e funções da 225 com os comandos do cabeçalho do arquivo. A restrição de status da 224 pode permanecer, porque aceita todos os status anteriores. Removê-la exige antes converter os intents `completed`.

Nenhuma migration foi aplicada em ambiente remoto.
