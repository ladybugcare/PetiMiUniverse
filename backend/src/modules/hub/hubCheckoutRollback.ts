import { randomUUID } from 'crypto';
import { cancelReceivableAtomic, reversePaymentSoft } from './hubFinanceLedger.js';

export type CheckoutRollbackCredit = {
  guardianId: string;
  amount: number;
  receivableId: string;
};

/**
 * Recuperação segura pós-194 após falha intermediária em checkout/receive_now.
 *
 * NÃO faz hard-delete de payments/lines/receivables (bloqueado por trigger/FK).
 * NÃO chama restoreHubCustomerCredit manual — o estorno via RPC já devolve crédito
 * com payment_id (evita crédito órfão / 2x).
 *
 * Ordem: estornar pagamentos posted → cancelar recebíveis (void_sale + restock sellable).
 */
export async function recoverCheckoutAfterPartialFailure(opts: {
  clinicId: string;
  userId: string | null;
  receivableIds: string[];
  postedPaymentIds: string[];
  reason?: string;
}): Promise<{ reversedPayments: number; cancelledReceivables: number; errors: string[] }> {
  const reason = (opts.reason ?? 'Rollback de checkout — falha intermediária').trim();
  const errors: string[] = [];
  let reversedPayments = 0;
  let cancelledReceivables = 0;

  for (const paymentId of opts.postedPaymentIds) {
    try {
      await reversePaymentSoft({
        paymentId,
        clinicId: opts.clinicId,
        userId: opts.userId,
        reason,
        mode: 'payment_reversal',
      });
      reversedPayments += 1;
    } catch (e) {
      const msg = (e as Error)?.message || String(e);
      // Já estornado / inexistente: seguir para cancelamento do recebível.
      if (!/já estornado|não encontrado/i.test(msg)) {
        errors.push(`reverse ${paymentId}: ${msg}`);
      }
    }
  }

  for (const receivableId of opts.receivableIds) {
    try {
      await cancelReceivableAtomic({
        clinicId: opts.clinicId,
        receivableId,
        idempotencyKey: randomUUID(),
        payloadHash: `checkout_rollback:${receivableId}:${reason}`,
        reason,
        intent: 'void_sale',
        userId: opts.userId,
        confirmStockReturn: true,
        stockReturnCondition: 'sellable',
      });
      cancelledReceivables += 1;
    } catch (e) {
      const msg = (e as Error)?.message || String(e);
      if (!/já cancelado|already_cancelled|não encontrado/i.test(msg)) {
        errors.push(`cancel ${receivableId}: ${msg}`);
      }
    }
  }

  return { reversedPayments, cancelledReceivables, errors };
}
