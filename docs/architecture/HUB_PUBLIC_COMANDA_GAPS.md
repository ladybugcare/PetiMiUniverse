# Comanda pública — gaps conhecidos (pós-redesign UI)

Documentação de limitações **não** resolvidas no redesign de UI/UX da comanda pública. Não inventar estados no frontend sem dados no backend.

## Estados financeiros ausentes na API pública

| Estado desejado | Situação | Motivo |
|---|---|---|
| Pagamento em processamento | Não observável | `hub_payment_intents` não muda para paid; inbox/webhook não são expostos ao tutor. Redirect InfinitePay não confirma baixa. |
| Pagamento não concluído / falhou | Não observável | Eventos `payment_failed` / `canceled` do provedor são ignorados no inbox Recebe. |
| Comprovante na página pública | Não disponível | `receipt_url` vive em `hub_payment_provider_transactions` e no checkout InfinitePay; `getPublicComanda` não expõe. Recibo autenticado exige `hub.financial.read`. |

## Integridade financeira (fora do escopo UI)

- Intent `open` com `amount_cents` pode ficar desatualizado se houver pagamento parcial no caixa **sem** supersede/regeneração do link Recebe. A UI mostra `balance_due` oficial; o checkout ainda pode cobrar o snapshot do intent.
- Links `superseded` / `cancelled_locally` não são revogados no provedor; pagamento em link antigo pode virar `stale_link_payment`.

## Contato / WhatsApp

- Branding da comanda pública usa `clinics.phone` (`resolveClinicPublicBranding`).
- `whatsapp_phone` do perfil público **não** entra no payload da comanda. CTA de ajuda usa `tel:` quando houver telefone.

## Evolução futura sugerida (chats separados)

1. Expor sinal mínimo de “pagamento em análise” (sem polling agressivo) após retorno do checkout, se o produto exigir.
2. Regenerar/invalidar intent quando `balance_due` mudar.
3. Incluir `whatsapp_phone` no branding público **somente** se configurado e consentido.
4. Comprovante público opcional (URL assinada ou link InfinitePay validado).
