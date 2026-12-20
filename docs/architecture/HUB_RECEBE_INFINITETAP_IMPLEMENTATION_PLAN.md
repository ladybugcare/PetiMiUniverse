# Plano de implementação — InfiniteTap no Petmi Recebe

**Status:** MVP assistido implementado no código (Fases 1–2). Spikes S1–S8 seguem em paralelo. Baixa automática continua fora.  
**Discovery:** [HUB_RECEBE_INFINITETAP_DISCOVERY.md](./HUB_RECEBE_INFINITETAP_DISCOVERY.md)  
**ADR vigente:** [ADR_HUB_RECEBE_INFINITEPAY.md](./ADR_HUB_RECEBE_INFINITEPAY.md)  
**Loop de fatias:** [HUB_DEV_LOOP.md](./HUB_DEV_LOOP.md)

Canal presencial InfiniteTap como capability do provider InfinitePay, no mesmo add-on Petmi Recebe. Sem novo domínio financeiro e sem misturar com billing SaaS Mercado Pago.

## Decisões travadas

1. MVP padrão = **assistido**. Baixa automática só entra se S2 ou S3 passarem e isso for registrado no discovery.
2. Callback do navegador **não** liquida recebível.
3. Não reutilizar `POST /api/hub/recebe/verify` nem `payment_check` para Tap, salvo spike positivo documentado.
4. QR contém só HTTPS PetMi + token opaco. Sem JWT, API Key ou deeplink InfinitePay como prova.
5. Celular precisa de sessão Hub autorizada (ou login) antes do claim. Token sozinho não autoriza.
6. Um intent aberto por origem: link e Tap não coexistem na mesma comanda/lote.
7. MVP de origem: **comanda**. `charge_bundle` fica fora (fluxo remoto do tutor, não presencial).
8. Config InfinitePay continua `ready` com handle + API Key, como hoje. Tap não usa a chave, mas o piloto já tem Checkout configurado.
9. Kill switch de ambiente `HUB_RECEBE_TAP_ENABLED` fail-closed, além do toggle da clínica `infinite_tap_enabled`.
10. Sem app nativo, PWA obrigatória, SSE, maquininha física ou Mercado Pago neste plano.
11. Fatias de chat: produto + testes baratos · smoke E2E filtrado · deploy SHA · gate. Não misturar.

## Gates

| Gate | Condição para seguir |
|------|----------------------|
| G0 | Spikes S1–S8 registrados no discovery com evidência |
| G1 | S4 passou na matriz iOS/Android. Sem isso, não implementar QR/bridge de produto |
| G2 | S8 definiu login obrigatório no celular (recomendado: sim) |
| G3 | S2/S3 falharam → Fase 3 assistida. S2 ou S3 passaram → ainda entregar assistido no MVP; P1 automática é fatia posterior |
| G4 | Testes unitários/integração do módulo Recebe Tap verdes |
| G5 | Smoke Playwright filtrado, depois deploy staging pelo ritual, depois gate |

S1 falho não bloqueia o MVP: o retorno visual fica mais frágil e a UI depende de polling + confirmação no desktop. S7 falho bloqueia débito; o MVP pode nascer só crédito até o spike passar.

## Fases

| Fase | Chat | Entrega | Não fazer |
|------|------|---------|-----------|
| **0** | spikes | Evidência S1–S8 + decisão assistido/P1 | Código de produto, deploy, E2E |
| **1** | produto | Migration + intent Tap + handoff + confirmação assistida + testes backend | UI completa, staging, regressão |
| **2** | produto | Settings, painel Caixa, bridge mobile, polling, testes hub-ui | Deploy, matriz E2E completa |
| **3** | smoke | Playwright filtrado do fluxo Tap assistido | `test:etapa-a/b` sem filtro |
| **4** | deploy | SHA staging API + Hub | Homologar com `railway up` |
| **5** | gate | Regressão acordada após SHA estável | Novas features no mesmo chat |
| **P1** | produto | Baixa automática S2S, só após G3 positivo | Começar P1 antes do MVP assistido estável |

## Fase 0 — spikes

Seguir o protocolo do discovery. Página mínima HTTPS de spike, pagamento real de R$ 1,00, sem liquidar recebível.

Saída obrigatória: tabela de registro do discovery preenchida e uma linha de decisão:

- `MVP assistido`
- ou `MVP assistido + P1 S2S` (P1 depois)

Se S4 falhar: parar e reavaliar PWA/wrapper. Não improvisar QR com `infinitepaydash://`.

## Fase 1 — backend

Migration aplicada no código: **`223_hub_recebe_infinite_tap.sql`** (`220`–`222` já existiam).

### Schema

- `hub_payment_intents.channel` aceitar `checkout_link | infinite_tap`.
- Snapshot Tap em `request_payload`: `amount`, `payment_method`, `installments`, `handle`, `doc_number`, `order_id`.
- Intent Tap: `checkout_url` nulo; `valid_until` curto (sugestão: 15 min para o intent presencial, independente das 72 h do link).
- Nova tabela `hub_payment_tap_handoffs`:
  - `id`, `clinic_id`, `unit_id`, `intent_id`, `created_by_user_id`
  - `token_hash` (nunca o token em claro)
  - `expires_at`, `claimed_at`, `claimed_by_user_id`
  - `status`: `pending | claimed | returned | expired | cancelled`
  - `return_payload` sanitizado (sinal fraco)
  - unique parcial: um handoff `pending|claimed` por intent
- `hub_payment_provider_transactions.slug` nullable quando o canal for Tap; unique de `transaction_nsu` permanece.
- `capture_method` aceitar `debit_card`.
- Inbox `source` aceitar `tap_return` e `tap_manual_confirm`.
- RLS service_role, no mesmo padrão da `203`.

### Serviços

Arquivos atuais a estender, sem criar outro módulo financeiro:

| Arquivo | Mudança |
|---------|---------|
| `backend/src/modules/hub/recebe/providers/types.ts` | Capabilities `checkout_link` / `infinite_tap`; factory de deeplink |
| `backend/src/modules/hub/recebe/providers/infinitePayProvider.ts` | Montar URL InfiniteTap; `paymentCheck` continua só Checkout |
| `backend/src/modules/hub/recebe/recebeIntentService.ts` | `createTapIntent`: reusar saldo, allocations, mínimo R$ 1,00, lock de origem; **não** chamar `/links` |
| `backend/src/modules/hub/recebe/recebeConfigService.ts` | `infinite_tap_enabled`, `doc_number` opcional em `public_config` |
| `backend/src/modules/hub/recebe/recebeAllocateService.ts` | Mapear `debit_card`; para Tap, método desconhecido **não** cai em `pix` |
| `backend/src/modules/hub/recebe/recebeInbox.ts` | `tap_return` só atualiza handoff/evento; não chama `confirmAndRecordTransaction` |
| novo `recebeTapHandoffService.ts` | Emitir token, claim atômico, expirar, cancelar handoff |
| novo `recebeTapConfirmService.ts` | Confirmação assistida: valida snapshot, grava txn, allocate, auditoria |

Regras do `createTapIntent`:

- `assertRecebeCreateAccess` + canal ligado + `HUB_RECEBE_TAP_ENABLED=true`.
- Revalidar saldo/snapshot como o link.
- Se já houver intent `checkout_link` aberto na origem: 409, pedir cancelar/supersede explícito.
- Fingerprint inclui canal, meio e parcelas.
- Valor parcial permitido até o saldo, se a UI enviar `amount_cents`; senão cobra o saldo.

### Rotas

Todas autenticadas, RBAC Recebe, isolamento `clinic_id`.

| Método | Rota | Permissão | Função |
|--------|------|-----------|--------|
| POST | `/api/hub/recebe/tap/intents` | `hub.recebe.create` | Cria intent Tap + handoff; devolve URL HTTPS do QR **uma vez** |
| GET | `/api/hub/recebe/tap/intents/:id` | `hub.recebe.read` | Status para polling (intent + handoff + txn/allocate) |
| POST | `/api/hub/recebe/tap/handoffs/claim` | `hub.recebe.create` | Celular autenticado faz claim do token |
| POST | `/api/hub/recebe/tap/handoffs/return` | `hub.recebe.create` | Persiste retorno como sinal fraco |
| POST | `/api/hub/recebe/tap/intents/:id/cancel` | `hub.recebe.create` | Cancela handoff/intent no Hub; não cancela o app |
| POST | `/api/hub/recebe/tap/intents/:id/confirm` | `hub.recebe.create` | Confirmação assistida auditada |
| PUT | `/api/hub/recebe/provider/infinitepay` | `hub.recebe.manage` | Passa a aceitar toggle Tap e `doc_number` |

`GET` de status **não** devolve o token do QR de novo. Regenerar QR = novo handoff, invalidando o anterior ainda `pending`.

Claim:

- Hash do token, TTL, clínica/unidade, intent `open`.
- Update atômico `pending → claimed`.
- Segundo claim → 409.
- Token expirado → 410.
- Usuário sem permissão ou de outra clínica → 403.

Confirmação assistida:

- Operador autenticado, intent da clínica, evidência `nsu` (obrigatório) e `aut` (se houver).
- Conferir valor, meio e parcelas com o snapshot.
- `handle`/`merchant_document` divergentes → exception, sem allocate.
- Gravar `hub_payment_intent_events` com `confirmed_by`, horário e payload sanitizado.
- Criar txn `paid` + allocate existente.
- Idempotente por `transaction_nsu`.
- Se o intent estiver `cancelled_locally|expired|superseded` e o saldo ainda bater, exception `needs_review` em vez de baixa silenciosa. Reusar a política de stale do link.

### Testes baratos da Fase 1

Jest em `backend/src/modules/hub/recebe/__tests__/`:

- flag Tap fail-closed
- create Tap não chama `/links`
- um intent aberto por origem (link vs Tap)
- claim único / expirado / outra clínica
- `tap_return` não aloca
- confirm assistido aloca e audita
- débito não vira `pix`
- pagamento tardio após cancel gera exception
- regressão: create/verify do Checkout Integrado inalterados

Comando:

```bash
cd backend && ./node_modules/.bin/jest --config jest.config.ts src/modules/hub/recebe/__tests__ --watchman=false --forceExit
```

## Fase 2 — Hub UI

Sem tela operacional nova.

| Arquivo | Mudança |
|---------|---------|
| `packages/hub-ui/src/pages/configuracoes/HubRecebeSettingsPage.tsx` | Toggle aproximação + `doc_number` + pré-requisitos |
| `packages/hub-ui/src/api/hubRecebeApi.ts` | Client das rotas Tap; status passa a expor canal |
| `packages/hub-ui/src/pages/finance/RecebePaymentSidePanel.tsx` | CTA Aproximação, meio/parcelas, QR (`react-qr-code` já existe), estados, polling 2–3 s, confirmar/cancelar |
| `packages/hub-ui/src/pages/finance/ComandaCheckoutDrawer.tsx` | Aviso de Tap em andamento, no mesmo padrão do link ativo |
| `apps/hub-web/src/App.tsx` | Rota autenticada `/hub/recebe/tap/:token` (bridge) e `/hub/recebe/tap/retorno` |
| nova página bridge | Login se preciso → claim → botão/abrir `infinitepaydash://` → fallback “Voltar ao Hub” |

UX desktop:

1. Aproximação só com add-on + config ready + canal ligado.
2. Valor, débito/crédito, parcelas.
3. QR + status.
4. Polling até confirmação, falha ou timeout.
5. Confirmar pagamento com NSU/AUT pré-preenchidos quando o retorno existir.

UX celular:

- Hub já aberto: **Abrir InfinitePay**, sem QR.
- QR do desktop: abre a bridge HTTPS, exige sessão, claim, depois o app.
- Não liquidar na bridge.

Copy obrigatória ao cancelar: cancelar o QR não desfaz cobrança já iniciada no InfinitePay.

Testes hub-ui: Vitest dos helpers de estado/CTA/QR URL. Sem Playwright nesta fatia.

## Fase 3 — smoke E2E filtrado

Spec novo, por exemplo `apps/hub-web/e2e/recebe-tap-smoke.spec.ts`, filtro `-g "Recebe Tap"`.

Casos mínimos (pular se flag/grant ausentes, como o smoke atual do Recebe):

- canal desligado: CTA ausente
- desktop gera QR HTTPS sem secret
- claim concorrente recusado
- retorno não marca recebível pago
- confirmação assistida liquida
- Checkout Integrado continua gerando link

Não rodar `test:etapa-a` / `test:etapa-b` completos neste chat.

## Fase 4 e 5 — deploy e gate

- Código em `staging`.
- API: `./scripts/hub-staging-api-deploy.sh deploy <sha>`.
- Hub: `./scripts/hub-git-staging.sh push`.
- Confirmar `commitHash` + health antes de qualquer QA remoto.
- Migration `220` aplicada em staging **antes** do smoke remoto.
- Gate só com SHA estável.

## P1 — baixa automática (fora do MVP)

Só depois de S2 ou S3 positivos **e** MVP assistido em staging.

- Consulta/webhook/assinatura conforme o contrato escrito da InfinitePay.
- Inbox durável, checagem independente, allocate no mesmo RPC.
- Manter confirmação assistida como fallback.
- Atualizar ADR: Tap com prova S2S equivalente ao `payment_check` do Checkout.

## Critérios de aceite do MVP

Os mesmos do discovery, seção 8, mais:

- `HUB_RECEBE_TAP_ENABLED` off esconde o canal e recusa create.
- Toggle da clínica off não quebra o link.
- `charge_bundle` não oferece Tap no MVP.
- Testes da Fase 1 e o smoke filtrado passam.
- Runbook do fundador ganha o fluxo Tap assistido e o aviso de ausência de sandbox.

## Fora deste plano

- Implementar antes da Fase 0.
- App nativo / wrapper, salvo S4 falho e nova decisão.
- Override de config por unidade (P2 do ADR).
- Take-rate / split.
- Estorno automático Tap (continua no app InfinitePay + exception, como o Checkout).

## Ordem sugerida de chats

1. Executar spikes e atualizar o registro no discovery.
2. Fase 1 backend + testes Jest.
3. Fase 2 UI + Vitest.
4. Smoke E2E filtrado.
5. Deploy SHA staging.
6. Gate / piloto Matilha.
7. P1 só se o gate de confirmação independente tiver passado.
