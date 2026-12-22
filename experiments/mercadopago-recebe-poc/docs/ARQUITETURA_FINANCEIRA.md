# Proposta de generalização dos bloqueios financeiros

Documento de proposta da Fase 0. Nenhuma migration foi criada e nenhuma função de produção foi alterada.

A decisão aprovada determina que os bloqueios financeiros sejam generalizados para todos os provedores e canais, considerando recebíveis compartilhados, independentemente de provedor, canal, comanda ou lote. As garantias das migrations 223 a 226 e os fluxos existentes da InfinitePay devem ser preservados.

## Garantias atuais

### Migration 223

Cria a estrutura do InfiniteTap, incluindo o handoff da cobrança por aproximação.

### Migration 224

Adiciona o status `completed` ao intent. O status está associado ao InfiniteTap confirmado e alocado.

### Migration 225

- `hub_recebe_intent_receivables` reúne os recebíveis de um intent por alocações gravadas, snapshot, comanda ou lote. Isso identifica recebível compartilhado entre comanda e lote.
- `hub_recebe_intent_block_reason` identifica pagamento sem alocação concluída, parcialmente alocado, em revisão, estorno externo sem tratamento e Tap usado sem pagamento confirmado.
- O trigger de inserção e reativação de intent recusa nova cobrança quando o recebível está quitado ou encerrado, ou quando outro intent ligado aos mesmos recebíveis tem um desses bloqueios.
- Locks consultivos são adquiridos em ordem estável por origem e por recebível.
- O índice `uniq_hub_payment_intents_open_source` impede dois intents em `open`, `creating` ou `creation_unknown` na mesma origem, sem distinguir provedor.
- Entre origens diferentes que compartilham recebível, a cobrança em andamento só é bloqueada quando um dos intents usa o canal `infinite_tap`:

```text
v_other.channel = 'infinite_tap' OR NEW.channel = 'infinite_tap'
```

- A baixa manual é bloqueada por cobrança Tap aberta e por pagamento não resolvido. Link aberto continua seguindo o fluxo existente, que o substitui na baixa da comanda.
- A alocação é bloqueada por estorno externo, divergência aberta ou colisão de NSU.

### Migration 226

Revoga a execução das oito funções da migration 225 para `PUBLIC`, `anon` e `authenticated`, e concede execução somente a `service_role`. A correção está em `0a3c75a0`.

## Lacuna com vários provedores

Na mesma origem, o índice único já impede duas cobranças abertas, inclusive de provedores diferentes.

Entre comanda e lote que compartilham recebível, dois links abertos podem coexistir quando nenhum intent é `infinite_tap`. Um link InfinitePay e um link Mercado Pago sobre o mesmo recebível, em origens diferentes, ficariam nessa situação.

## Proposta

A unidade de bloqueio passa a ser o recebível, em qualquer origem que o contenha.

| Situação | Regra proposta | Relação com o comportamento atual |
|---|---|---|
| Recebível quitado, cancelado ou estornado | Recusar nova cobrança | Mantém a migration 225 |
| Pagamento não alocado, parcialmente alocado ou em revisão | Bloquear nova cobrança de qualquer provedor e canal sobre o mesmo recebível | Mantém e aplica a todos os provedores |
| Estorno externo sem tratamento | Bloquear nova cobrança e alocação | Mantém |
| Chargeback em aberto | Bloquear nova cobrança sobre o recebível até tratamento | Acrescenta o caso do Mercado Pago |
| Tap usado sem pagamento confirmado | Manter bloqueio `tap_payment_unconfirmed` | Mantém InfiniteTap |
| Cobrança aberta na mesma origem | Manter índice único | Mantém |
| Cobrança aberta em outra origem com recebível compartilhado | Bloquear quando houver intent em `open`, `creating` ou `creation_unknown`, para qualquer combinação de provedor e canal | Remove a condição que exige participação de `infinite_tap` |
| Cobrança substituída, expirada ou cancelada localmente | Não bloquear como cobrança aberta; pagamento recebido depois segue pendência de link substituído | Mantém a política de `stale_link_payment` |
| Troca de provedor em cobrança aberta | Depende da pendência 3 da seção 20 | Sem decisão nesta fase |
| Baixa manual com link aberto | Depende da decisão sobre substituição por baixa manual e da possibilidade de invalidar o checkout no provedor | O comportamento atual do link InfinitePay permanece até decisão |
| Baixa manual com Tap aberto | Continuar bloqueada | Mantém |
| Alocação com divergência, colisão ou estorno | Continuar bloqueada | Mantém, incluindo divergências do Mercado Pago |

### Concorrência

Manter os locks consultivos por origem e por recebível, na mesma ordem. A verificação do recebível compartilhado ocorre dentro da transação que detém esses locks.

### Privilégios

Qualquer função alterada ou criada reaplica a restrição da migration 226: execução revogada de `PUBLIC`, `anon` e `authenticated`, concedida somente a `service_role`.

### Homologação do InfiniteTap

A alteração das funções da migration 225 fica fora desta fase. Quando for implementada, deve ocorrer na branch `feat/hub-recebe-mercadopago`, depois de incorporar correções que a homologação do InfiniteTap trouxer para `staging`. Os testes de concorrência do InfiniteTap devem continuar passando, incluindo:

- link InfinitePay e InfiniteTap;
- baixa manual com Tap aberto;
- Tap usado sem confirmação;
- pagamento não alocado e estorno externo.

### Casos de teste propostos para a implementação futura

- Link InfinitePay e link Mercado Pago na mesma origem.
- Link InfinitePay na comanda e link Mercado Pago no lote com recebível compartilhado.
- Link Mercado Pago na comanda e link InfinitePay no lote com recebível compartilhado.
- Link Mercado Pago e InfiniteTap sobre o mesmo recebível.
- Dois links Mercado Pago em comanda e lote com recebível compartilhado.
- Baixa manual com cobrança Mercado Pago aberta, conforme a decisão pendente.
- Pagamento não alocado, estorno e chargeback de qualquer provedor.
- Privilégios restritos a `service_role`.

## Dados financeiros do Mercado Pago

A proposta mantém a alocação do valor bruto nos recebíveis. Taxa efetiva, valor líquido, data de aprovação e data de liberação ficam registrados na transação do provedor para conciliação, sem sobrescrever `hub_clinic_settings.card_machine_fees`.

Pagamento aprovado e dinheiro liberado são informações separadas.

Reembolso parcial e chargeback precisam de pendência própria. A fonte das taxas em Orders depende do spike CP13.
