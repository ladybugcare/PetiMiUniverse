# Runbook — Parceiros Fundadores e cobrança Hub

Modelo canônico: [COMMERCIAL_MODEL.md](./COMMERCIAL_MODEL.md).

## Princípios

1. **Nunca** iniciar cobrança Mercado Pago automaticamente ao expirar `beta_free_until` / trial.
2. Fundador ≠ trial ≠ beta de catálogo público. Origem de direito: `founder_beta`.
3. Condições especiais **por item** (plano, módulos, extensões, capacidade) via **proposta comercial** versionada + aceite CADMIN.
4. Aceite da proposta deve permitir **contratação efetiva** do plano base pelo valor negociado (grava `override_monthly_cents` / composição no snapshot), não apenas registrar a proposta.
5. Preservar benefícios existentes; novos itens exigem previsão no acordo + aceite + autorização financeira.
6. Não eliminar benefícios automaticamente em upgrades; não estender a novos itens sem previsão.
7. **`beta_discount_percent`** é legado: histórico apenas; **não** entra no checkout.
8. Recebe permanece piloto Matilha — **não** liberar automaticamente para Fundadores.

## Campos em `clinic_hub_subscriptions`

| Campo | Uso |
|-------|-----|
| `is_beta` / `status=beta` | Acesso Fundador/Beta; sem teto de porte enquanto grant ativo |
| `beta_free_until` | Fim do período gratuito (comunicar antes) |
| `override_monthly_cents` | Valor cobrado no MP no checkout (preço negociado aceito) |
| `beta_notes` | Registro da oferta (legado / notas livres) |
| `access_grant_origin` | `founder_beta` \| `trial` \| … |
| Propostas | `hub_platform_commercial_proposals` (+ items) — fonte de composição aceita |

## Fluxo operacional (propostas)

1. Admin cria/envia proposta com itens (plano base obrigatório para contratação; demais categorias estruturadas).
2. CADMIN visualiza e **aceita** → snapshot de composição + `override_monthly_cents` do plano base negociado.
3. Checkout MP usa o valor negociado aceito; autorização financeira explícita no checkout.
4. Benefícios não previstos no acordo **não** são herdados automaticamente.

## Fluxo legado (ainda válido)

1. Admin → **Gerenciar Fundador**: `beta_free_until` + `override_monthly_cents` + notas.
2. CADMIN inicia checkout em `/hub/assinatura` quando aplicável.
3. Charge: `chargeAmountCents(preço_plano, override_monthly_cents)`.

## Go-live do catálogo pago

1. Confirmar enforcement (limites + módulos) em staging.
2. `HUB_SUBSCRIPTION_MODE=catalog` só após Fases estáveis + decisão explícita.
3. Manter clínicas Fundador sem cobrança automática até conversão com aceite.

## Acesso / inadimplência

| Status | Comportamento |
|--------|----------------|
| `pending_payment` (nunca pago) | Soft-lock; banner |
| `past_due` na graça | **full** + banner (`HUB_PAST_DUE_GRACE_DAYS`, default 7) |
| Pós-graça / suspended / canceled | Continuidade / read_history |
| Trial | full Essencial-equivalente; contratação antecipada **sem cobrança** antes do fim do trial |

Variável opcional: `HUB_PAST_DUE_GRACE_DAYS=7`. Continuidade: `HUB_CONTINUITY_ENFORCE` off até homologação.
