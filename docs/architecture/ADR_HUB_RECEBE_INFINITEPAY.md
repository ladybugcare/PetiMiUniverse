# ADR — Petmi Recebe + InfinitePay (cobrança ao tutor)

## Status

Aceito (implementação P0/P1 na branch `feat/hub-infinity-pay`).

## Contexto

Cobrança online ao tutor é add-on **Petmi Recebe**, não nativo de todos os planos. InfinitePay é o primeiro provedor. Distinto da assinatura SaaS Mercado Pago.

## Decisão

1. Quatro controles independentes: feature flag `HUB_RECEBE_ENABLED` · grant `clinic_hub_addon_entitlements` · RBAC `hub.recebe.*` · config do provedor.
2. `is_beta` **não** libera Recebe.
3. Três eixos: intent (cobrança) · `hub_payment_provider_transactions` (dinheiro confirmado) · allocate via `hub_post_payment`.
4. Webhook sem assinatura → sempre `payment_check` antes de gravar txn; inbox durável antes do ACK.
5. Descontos dashboard InfinitePay desligados; Hub não envia `options.discounts` no MVP.
6. `settled` ≠ baixa; `paid_amount` vs `amount` preservados; sem taxa maquininha local.

## Consequências

- Migrations `202`–`204`.
- Runbook fundador sem sandbox oficial.
- Bundle multi-allocation em P1 (mesmo allocate RPC).
- P2 adiado: UI override por unidade (schema `unit_id` pronto), `plan_included`, billing automático do add-on, allowlist avançada.
- Canal presencial InfiniteTap: MVP assistido no mesmo add-on (`channel=infinite_tap`). QR HTTPS + claim autenticado; `result_url` não liquida; baixa só em `POST /recebe/tap/intents/:id/confirm`. Discovery: [HUB_RECEBE_INFINITETAP_DISCOVERY.md](./HUB_RECEBE_INFINITETAP_DISCOVERY.md).
- Plano de implementação (fases e gates): [HUB_RECEBE_INFINITETAP_IMPLEMENTATION_PLAN.md](./HUB_RECEBE_INFINITETAP_IMPLEMENTATION_PLAN.md).
