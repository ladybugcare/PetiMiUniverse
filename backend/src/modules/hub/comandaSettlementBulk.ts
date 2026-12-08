/**
 * Liquidação em lote: cada comanda passa por hub_settle_comanda (uma transação).
 * Sem bill+pay com compensação.
 */

import { randomUUID } from 'crypto';
import {
  getSettlementPreview,
  settleComanda,
  SettlementError,
} from './comandaSettlementService.js';
import { isComandaSettleV1Enabled } from './comandaSettlementTypes.js';
import {
  buildSettlementBillGroups,
  getHubComandaDetailPayload,
  tryAutoCloseComanda,
} from './hubComandasController.js';

export type BulkSettleResultRow = {
  comanda_id: string;
  receivable_ids: string[];
  settlement_id?: string;
  error?: string;
  code?: string;
};

/**
 * Recebe saldo (ou só fatura) de uma comanda via settle atômico.
 * Usado pelo checkout-bulk quando HUB_COMANDA_SETTLE_V1 está ligado.
 */
export async function settleOneComandaForBulk(opts: {
  clinicId: string;
  comandaId: string;
  mode: 'receive' | 'bill_only';
  paymentMethod?: string | null;
  cashSessionId?: string | null;
  dueDate?: string | null;
  userId: string | null;
  /** Chave por comanda; se ausente, gera UUID (sem replay cross-request). */
  idempotencyKey?: string | null;
}): Promise<BulkSettleResultRow> {
  const { clinicId, comandaId, mode, paymentMethod, cashSessionId, dueDate, userId } = opts;

  if (!isComandaSettleV1Enabled()) {
    return {
      comanda_id: comandaId,
      receivable_ids: [],
      error: 'Settle desabilitado — bulk atômico indisponível',
      code: 'SETTLE_DISABLED',
    };
  }

  try {
    const preview = await getSettlementPreview({ clinicId, comandaId });
    if (preview.balance_due <= 0.02 && preview.open_item_ids.length === 0) {
      await tryAutoCloseComanda(comandaId, clinicId);
      return {
        comanda_id: comandaId,
        receivable_ids: preview.active_receivable_ids,
      };
    }

    if (mode === 'receive' && preview.balance_due > 0.02 && !paymentMethod) {
      return {
        comanda_id: comandaId,
        receivable_ids: [],
        error: 'payment_method obrigatório para receive_now',
        code: 'PAYMENT_METHOD_REQUIRED',
      };
    }

    if (mode === 'bill_only' && preview.open_item_ids.length === 0) {
      return {
        comanda_id: comandaId,
        receivable_ids: preview.active_receivable_ids,
        error: preview.balance_due > 0.02 ? undefined : undefined,
      };
    }

    const detail = await getHubComandaDetailPayload(comandaId, clinicId);
    const built = await buildSettlementBillGroups({
      clinicId,
      comandaId,
      detail,
      grouping: 'all',
      dueDate: dueDate ?? null,
      userId,
    });
    if (!built.ok) {
      return {
        comanda_id: comandaId,
        receivable_ids: [],
        error: built.error,
        code: built.code,
      };
    }

    const idempotencyKey = opts.idempotencyKey || randomUUID();
    const payments =
      mode === 'receive' && preview.balance_due > 0.02
        ? [
            {
              payment_transaction_id: randomUUID(),
              amount: preview.balance_due,
              payment_method: String(paymentMethod),
              cash_session_id: cashSessionId ?? null,
              installments: 1,
            },
          ]
        : [];

    const result = await settleComanda({
      clinicId,
      comandaId,
      idempotencyKey,
      mode,
      previewToken: preview.preview_token,
      expectedBalanceDue: preview.balance_due,
      payments,
      groups: built.groups,
      stockOuts: built.stockOuts,
      actorUserId: userId,
      unitId: (detail.comanda as { unit_id?: string | null }).unit_id ?? null,
      acknowledgeActivePaymentLink: true,
    });

    return {
      comanda_id: comandaId,
      receivable_ids: result.receivable_ids,
      settlement_id: result.settlement_id,
    };
  } catch (e: unknown) {
    if (e instanceof SettlementError) {
      return {
        comanda_id: comandaId,
        receivable_ids: [],
        error: e.message,
        code: e.code,
      };
    }
    return {
      comanda_id: comandaId,
      receivable_ids: [],
      error: (e as Error)?.message || 'Erro ao liquidar comanda',
    };
  }
}
