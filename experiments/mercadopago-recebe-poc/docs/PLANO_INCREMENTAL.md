# Plano incremental e estimativas

Estimativas para uma pessoa de engenharia, em dias úteis. São previsões de planejamento e dependem dos resultados dos spikes e da estabilidade da homologação do InfiniteTap.

## Decisão

O MVP adota **OAuth centralizado com PKCE**. A economia estimada do modelo de credenciais próprias não justifica a incerteza contratual nem a complexidade adicional de configuração para os clientes.

A estimativa do modelo de credenciais próprias fica registrada como histórico, na seção final. Esse modelo não será oferecido em produção.

## Estimativa com OAuth

A estimativa original do discovery era de 27 a 41 dias úteis. A revisão após a aprovação da Fase 0, com OAuth, é de 23 a 34 dias.

| Etapa | Estimativa |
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

As garantias financeiras permanecem: arquitetura multiprovedor, bloqueios entre provedores e canais, painel unificado, Checkout Pro via Orders, conciliação, webhooks, taxas efetivas, estornos, idempotência e isolamento entre estabelecimentos.

Point físico continua posterior, com a estimativa original de 8 a 12 dias. Point Tap permanece fora do MVP.

## Sequência proposta

| Ordem | Entrega | Gate |
|---|---|---|
| 0 | Discovery, laboratório isolado e decisão pelo OAuth centralizado com PKCE | Laboratório preparado para autorização OAuth de teste |
| 1 | Spikes de OAuth, Orders e isolamento | Orders validada com token OAuth de teste; recebimento direto, comissão e e-mail do pagador observados |
| 2 | Generalização do Recebe e dos bloqueios | InfinitePay e InfiniteTap sem regressão |
| 3 | OAuth: conexão, callback, PKCE, tokens cifrados, renovação, desconexão e identificação da conta | Conta de teste conectada e isolada do billing |
| 4 | Checkout | Cobrança de teste para comanda e lote |
| 5 | Conciliação | Pagamento de teste alocado uma única vez; webhook associado ao estabelecimento correto |
| 6 | Taxas efetivas | Taxas e liberação registradas sem alterar a configuração da clínica |
| 7 | Estornos | Pendências de reembolso e chargeback corretas |
| 8 | Homologação | Aceite do piloto em staging |
| 9 | Point físico | Depois do Checkout Pro estável |

A integração definitiva depende de autorização posterior. Esta fase não altera `staging`, `main`, billing, InfiniteTap, migrations ou flags.

## Reaproveitamento considerado

- add-on `recebe`, grants e permissões;
- configuração versionada por clínica e provedor;
- intents, alocações, eventos e pendências;
- inbox durável do Recebe;
- `hub_allocate_provider_transaction`, `hub_post_payment` e `hub_reverse_payment_transaction`;
- criptografia AES-256-GCM dos segredos;
- bloqueios das migrations 225 e 226;
- preparação dos recebíveis da comanda;
- painel **Cobrar — Comanda**;
- página pública da comanda e do lote;
- política de pagamento em link substituído;
- lógica de validação HMAC do webhook Mercado Pago;
- padrão de conciliação periódica do billing.

## Histórico — estimativa com credenciais próprias

| Etapa | Estimativa proposta na revisão anterior |
|---|---|
| Laboratório | 2 a 4 dias |
| Generalização do Recebe | 3 a 5 dias |
| Configuração com credenciais próprias | 3 a 4 dias |
| Checkout | 4 a 5 dias |
| Conciliação | 3 a 5 dias |
| Taxas efetivas | 2 a 3 dias |
| Estornos | 2 a 3 dias |
| Homologação | 3 a 4 dias |
| **Total** | **22 a 33 dias** |

Essa redução estimada de 1 dia em cada extremo não justificou a adoção do modelo.
