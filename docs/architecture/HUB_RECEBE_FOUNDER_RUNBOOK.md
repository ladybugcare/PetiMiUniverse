# Runbook — Petmi Recebe (fundadores / InfinitePay)

## Pré-requisitos

1. Migrations `202_create_hub_recebe_addon_entitlements.sql`, `203_create_hub_recebe_payment_core.sql`, `204_hub_allocate_provider_transaction.sql`.
2. Backend: `HUB_RECEBE_ENABLED=true`, `HUB_TUTOR_PAYMENT_SECRETS_KEK` (≥32 chars), `HUB_TUTOR_PAYMENT_SECRETS_KEK_ID`, `BACKEND_PUBLIC_URL` (HTTPS público), `HUB_WEB_URL`, `CRON_SECRET` (poll inbox).
3. Conta InfinitePay da **clínica** com Checkout Integrado ligado + API Key `inchk_…`.
4. **Desligar descontos gerais** na dashboard InfinitePay (política P0).

## Ativar fundador (grátis)

```http
PUT /api/admin/clinics/:clinicId/recebe
{ "status": "active", "source": "founder_comp", "reason": "Parceiro fundador" }
```

(requer role `admin` da plataforma)

## Configurar na clínica

CADMIN → **Configurações do sistema** → **Petmi Recebe**: handle + API Key + validade (horas).

Rota: `/hub/configuracoes-sistema/petmi-recebe`

## Teste controlado (sem sandbox)

1. Gerar link de comanda com valor ≥ R$ 1,00.
2. Pagar de verdade (Pix/cartão).
3. Confirmar webhook/redirect → txn `paid` → allocate → recebível liquidado.
4. Estornar no App InfinitePay → exception `external_refund` (baixa Hub não é automática).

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
