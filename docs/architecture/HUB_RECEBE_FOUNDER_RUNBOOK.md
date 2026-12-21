# Runbook — Petmi Recebe (fundadores / InfinitePay)

## Pré-requisitos

1. Migrations `202_create_hub_recebe_addon_entitlements.sql`, `203_create_hub_recebe_payment_core.sql`, `204_hub_allocate_provider_transaction.sql` e, para aproximação, `223_hub_recebe_infinite_tap.sql`. Antes de publicar o encerramento do intent após a confirmação do Tap, aplicar também `224_hub_recebe_tap_intent_completed.sql`, somente com autorização.
2. Backend: `HUB_RECEBE_ENABLED=true`, `HUB_TUTOR_PAYMENT_SECRETS_KEK` (≥32 chars), `HUB_TUTOR_PAYMENT_SECRETS_KEK_ID`, `BACKEND_PUBLIC_URL` (HTTPS público), `HUB_WEB_URL`, `CRON_SECRET` (poll inbox). InfiniteTap: `HUB_RECEBE_TAP_ENABLED=true` (fail-closed se ausente).
3. Conta InfinitePay da **clínica** com Checkout Integrado ligado + API Key `inchk_…`.
4. **Desligar descontos gerais** na dashboard InfinitePay (política P0).

## Ativar fundador (grátis)

```http
PUT /api/admin/clinics/:clinicId/recebe
{ "status": "active", "source": "founder_comp", "reason": "Parceiro fundador" }
```

(requer role `admin` da plataforma)

## Configurar na clínica

CADMIN → **Configurações do sistema** → **Petmi Recebe**: handle + API Key + validade (horas). Para o caixa presencial, ligar **aproximação (InfiniteTap)** e, se quiser, CPF/CNPJ da conta.

Rota: `/hub/configuracoes-sistema/petmi-recebe`

## Teste controlado (sem sandbox)

Não há sandbox InfinitePay. Link e Tap usam pagamento real.

### Checkout por link

1. Gerar link de comanda com valor ≥ R$ 1,00.
2. Pagar de verdade (Pix/cartão).
3. Confirmar webhook/redirect → txn `paid` → allocate → recebível liquidado.
4. Estornar no App InfinitePay → exception `external_refund` (baixa Hub não é automática).

### InfiniteTap assistido (comanda)

1. Ligar `HUB_RECEBE_TAP_ENABLED=true` e o toggle da clínica.
2. No caixa, abrir Pagamento → Aproximação, escolher crédito/débito e gerar o QR HTTPS.
3. No celular da clínica, ler o QR. O login no Hub não é exigido nessa página. Tocar em **Abrir InfinitePay** e cobrar ≥ R$ 1,00.
4. O retorno do app só atualiza o status e deve mostrar que foi registrado. No desktop, conferir NSU/AUT preenchidos a partir do retorno. Informar valor, meio e parcelas do comprovante e usar **Confirmar e lançar**. Se o retorno não for registrado, o celular oferece nova tentativa de envio. Se o retorno não chegar ao Hub, o NSU pode ser informado manualmente.
5. Reabrir o painel não troca o QR. Para substituir um QR pendente ou expirado antes do uso, usar **Gerar novo QR**.
6. Se o pagamento foi estornado no aplicativo InfinitePay, usar **Registrar estorno feito na InfinitePay** e regularizar a pendência em **Financeiro → Pendências — pagamento online**.
7. Cancelar o QR **não** desfaz cobrança já iniciada no InfinitePay.
8. Estornar no App InfinitePay se o teste não deve permanecer cobrado. A funcionalidade de aproximação permanece restrita ao estabelecimento do Giovanni.

## Suspender / cancelar

`PUT .../recebe` com `status: suspended|canceled`.

- Bloqueia **novos** links.
- Webhooks/settles de intents antigos continuam.
- Histórico e secrets preservados.

## Inbox preso

`POST /api/hub/recebe/inbox/poll` com header `x-cron-secret`.

Ou `POST /api/hub/recebe/inbox/:id/reprocess` (CADMIN `hub.recebe.manage`).

## Matriz de testes (P0/P1)

| Caso | Camada | Como |
|------|--------|------|
| Flag off / grant ausente → create 403 | unit | `recebeFeatureFlag` + `assertRecebeCreateAccess` |
| Tap fail-closed / claim / confirm assistido | unit | `recebeTapFeatureFlag` + `recebeTapFlow.unit.test` |
| Secrets AES-GCM roundtrip | unit | `recebeSecrets.unit.test` |
| Inbox dedupe key estável | unit | `recebeInboxDedupe.unit.test` |
| InfinitePay payload `single_payment` + `valid_until` | unit | `infinitePayProvider.unit.test` |
| Crash após inbox persist | integração/manual | enqueue → kill → poll/reprocess cria txn |
| Dup delivery webhook | integração/manual | mesmo dedupe_key → 1 inbox |
| Redirect sem webhook | E2E/manual | `/pagamentos/infinitepay/retorno` enfileira |
| Amount mismatch / paid_amount > amount | integração/manual | exception `amount_mismatch`; ledger usa `amount` |
| Stale link incompatível | integração/manual | exception `stale_link_payment` |
| Bundle multi-allocation | P1 | intent `charge_bundle` + RPC allocate |
| Fee maquininha | integração | payments Recebe com `card_fee_*=null` |
| Cobrança real R$1 + estorno App | runbook | sem sandbox oficial |

Unitários: `cd backend && ./node_modules/.bin/jest --config jest.config.ts src/modules/hub/recebe/__tests__ --watchman=false --forceExit`

E2E smoke filtrado: `npx playwright test recebe-smoke -g "Recebe"` (pula se flag/credenciais ausentes).

## P2 (fora deste release)

UI de override por unidade, `plan_included` automático, billing do add-on e allowlist avançada. Schema já aceita `unit_id` em configs.
