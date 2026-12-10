# Invariantes — Fase 1B+ (billing platform Hub)

Contrato entre fases 1A–1E / MVP mensal. Modelo comercial: [COMMERCIAL_MODEL.md](./COMMERCIAL_MODEL.md).
Implementação: `hubPlatformBillingProcessor.ts`, `hubCommercialAccess.ts`, migrations 207–213+.

## Extensão de vigência

1. Extensão de `current_period_end` é **idempotente**:
   - por `mp_authorized_payment_id` / `mp_payment_id`;
   - **e** por competência (`billing_period_key`), com índice único parcial `period_applied = true`.
2. Pagamentos distintos no **mesmo ciclo** são **registrados** para auditoria; não estendem vigência de novo.
3. Competência prefere `debit_date` (`competence_source`), nunca a data do webhook/aprovação tardia isolada.
4. Falha de cobrança **não** invalida retroativamente um período já marcado como pago.
5. Estorno / parcial / chargeback: `payment_outcome` + evento append-only; **sem** redução automática de vigência e **sem** auto-suspensão comercial.

## Conciliação independente

`runPlatformBillingReconcileSweep` reconsulta a API MP (intents `mp_submitted`/`outcome_unknown`, assinaturas com ponteiro MP, preapprovals chargeable). Poll da inbox **não** substitui essa varredura.

## Ativação paga

`preapproval.authorized` isoladamente **não** libera plano pago. Ativação exige cobrança aprovada server-side.

## Acesso comercial (MVP)

1. Graça `past_due` (default 7 dias): `access_mode=full` + banner; pós-graça: continuity / `read_history`.
2. Trial: Essencial-equivalente; contratação antecipada **não** dispara cobrança MP antes de `access_grant_expires_at` / fim do trial.
3. Quote/`intent_quote` e snapshot `pending` **não** concedem direitos; só `current_contract_snapshot_id` + `contracted`.
4. Continuidade operacional implementada e testada; `HUB_CONTINUITY_ENFORCE` permanece **off** até homologação.
