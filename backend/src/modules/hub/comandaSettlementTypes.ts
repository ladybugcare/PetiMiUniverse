/**
 * Tipos e helpers do settle (liquidação atômica da comanda).
 * Fontes de verdade: computeComandaBalancePayload + RPC hub_settle_comanda.
 */

import { createHash } from 'crypto';

export const BALANCE_EPSILON = 0.02;
export const LATE_ADDITIONAL_REOPEN_WINDOW_DAYS = 7;

export type SettlementMode = 'receive' | 'bill_only';

export type SettlementReceivableLinePreview = {
  id: string;
  description: string;
  quantity: number;
  unit_amount: number;
  line_total: number;
  pet_id: string | null;
  comanda_item_id: string | null;
};

export type SettlementReceivablePreview = {
  receivable_id: string;
  created_at: string | null;
  due_date: string | null;
  status: string;
  original_amount: number;
  final_amount: number;
  paid_amount: number;
  balance_amount: number;
  lines: SettlementReceivableLinePreview[];
};

export type SettlementOpenItemPreview = {
  id: string;
  description: string;
  quantity: number;
  unit_amount: number;
  line_total: number;
  pet_id: string | null;
  origin_type: string | null;
  origin_id: string | null;
  item_kind: string | null;
};

export type SettlementActivePaymentLink = {
  intent_id: string;
  checkout_url: string | null;
  amount_cents: number;
  valid_until: string | null;
  status: string;
  channel?: string | null;
  provider?: string | null;
};

/** Aviso não bloqueante: item já faturado cuja origem ainda existe com qtd/valor diferente. */
export type SettlementOriginDivergence = {
  origin_key: string;
  message: string;
};

/** Linha desejada (snapshot da origem) usada só para comparar divergência. */
export type SettlementDesiredOriginLine = {
  origin_type: string | null;
  origin_id: string | null;
  quantity: number;
  unit_amount: number;
};

export type ComandaSettlementPreview = {
  comanda_id: string;
  clinic_id: string;
  balance_due: number;
  open_net: number;
  header_discount_on_open: number;
  receivables: SettlementReceivablePreview[];
  open_items: SettlementOpenItemPreview[];
  open_item_ids: string[];
  active_receivable_ids: string[];
  preview_token: string;
  allow_by_pet: boolean;
  origin_in_sync: boolean;
  /** Presente só quando há divergência entre item faturado e origem atual (não bloqueia). */
  origin_divergence?: SettlementOriginDivergence[];
  settle_available: boolean;
  active_payment_link: SettlementActivePaymentLink | null;
  paid_total: number;
  total_amount: number;
  net_total: number;
};

export type SettlementPaymentLineInput = {
  /** Identidade da transação real (cartão R$200, PIX R$70). */
  payment_transaction_id: string;
  amount: number;
  payment_method: string;
  cash_session_id?: string | null;
  installments?: number;
  tendered_amount?: number | null;
  notes?: string | null;
  card_fee_rate_percent?: number | null;
  card_fee_amount?: number | null;
  net_amount?: number | null;
};

export type SettlementAllocationPlan = {
  payment_transaction_id: string;
  receivable_id: string;
  /** Índice do grupo novo criado no bill (quando receivable ainda não existe). */
  new_group_index?: number | null;
  amount: number;
  payment_method: string;
  cash_session_id?: string | null;
  installments?: number;
  tendered_amount?: number | null;
  notes?: string | null;
  card_fee_rate_percent?: number | null;
  card_fee_amount?: number | null;
  net_amount?: number | null;
  /** Chave derivada: settle_key + tx + receivable. */
  idempotency_key: string;
};

export type SettleComandaInput = {
  clinicId: string;
  comandaId: string;
  idempotencyKey: string;
  mode: SettlementMode;
  previewToken: string;
  expectedBalanceDue: number;
  payments: SettlementPaymentLineInput[];
  /**
   * Grupos de faturamento (mesma forma de `CheckoutBillGroup` consumida pelo
   * RPC hub_checkout_comanda_bill): `{ source_id, unit_id, guardian_id,
   * original_amount, final_amount, header_discount_applied, due_date, lines[] }`.
   */
  groups: Array<{
    source_id?: string;
    unit_id?: string | null;
    guardian_id?: string | null;
    original_amount?: number;
    final_amount: number;
    header_discount_applied?: number;
    due_date?: string | null;
    lines?: Array<{ comanda_item_id?: string | null }>;
    [k: string]: unknown;
  }>;
  stockOuts?: unknown[];
  actorUserId?: string | null;
  unitId?: string | null;
  acknowledgeActivePaymentLink?: boolean;
  /** Data comercial YYYY-MM-DD. Ausente ou hoje = fluxo atual. */
  saleDate?: string | null;
  saleDateReason?: string | null;
  cashDisposition?: 'drawer_today' | 'already_closed' | null;
  /**
   * Faturamento preparatório de uma cobrança integrada: não substitui intents
   * em aberto da comanda. O fluxo manual mantém a substituição existente.
   */
  preserveOpenIntents?: boolean;
  /**
   * Faturamento preparatório de link ou QR: não envia a comanda ao financeiro.
   * «Deixar pendente» continua marcando o envio ao financeiro.
   */
  skipFinanceHandoff?: boolean;
};

export type SettleComandaResult = {
  replayed: boolean;
  settlement_id: string;
  receivable_ids: string[];
  payment_ids: string[];
  allocations: Array<{
    payment_id: string;
    payment_transaction_id: string;
    receivable_id: string;
    amount: number;
  }>;
  comanda: Record<string, unknown>;
  detail?: Record<string, unknown>;
};

/** Feature flag: settle v1. Padrão ligado (exceto produção sem env). */
export function isComandaSettleV1Enabled(): boolean {
  const raw = String(process.env.HUB_COMANDA_SETTLE_V1 ?? '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false;
  if (raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true;
  // Sem env: ligado em não-produção; produção exige env explícita.
  return String(process.env.NODE_ENV ?? '').toLowerCase() !== 'production';
}

/**
 * Aloca pagamentos FIFO: recebíveis existentes (created_at, id) primeiro;
 * grupos novos por último. Uma linha de pagamento pode ser dividida.
 */
export function allocatePaymentsFifo(opts: {
  payments: SettlementPaymentLineInput[];
  existingReceivables: Array<{ receivable_id: string; balance_amount: number; created_at: string | null }>;
  newGroupBalances: Array<{ group_index: number; balance_amount: number }>;
  settleIdempotencyKey: string;
}): SettlementAllocationPlan[] {
  const existing = [...opts.existingReceivables]
    .filter((r) => r.balance_amount > BALANCE_EPSILON)
    .sort((a, b) => {
      const ta = a.created_at ? Date.parse(a.created_at) : 0;
      const tb = b.created_at ? Date.parse(b.created_at) : 0;
      if (ta !== tb) return ta - tb;
      return a.receivable_id.localeCompare(b.receivable_id);
    });

  const targets: Array<{
    receivable_id: string | null;
    new_group_index: number | null;
    remaining: number;
  }> = [
    ...existing.map((r) => ({
      receivable_id: r.receivable_id,
      new_group_index: null as number | null,
      remaining: round2(r.balance_amount),
    })),
    ...opts.newGroupBalances
      .filter((g) => g.balance_amount > BALANCE_EPSILON)
      .map((g) => ({
        receivable_id: null as string | null,
        new_group_index: g.group_index,
        remaining: round2(g.balance_amount),
      })),
  ];

  const plans: SettlementAllocationPlan[] = [];
  for (const pay of opts.payments) {
    let remainingPay = round2(pay.amount);
    if (remainingPay <= BALANCE_EPSILON) continue;

    for (const target of targets) {
      if (remainingPay <= BALANCE_EPSILON) break;
      if (target.remaining <= BALANCE_EPSILON) continue;
      const amount = round2(Math.min(remainingPay, target.remaining));
      if (amount <= BALANCE_EPSILON) continue;

      const receivableKey = target.receivable_id ?? `new:${target.new_group_index}`;
      plans.push({
        payment_transaction_id: pay.payment_transaction_id,
        receivable_id: target.receivable_id ?? '',
        new_group_index: target.new_group_index,
        amount,
        payment_method: pay.payment_method,
        cash_session_id: pay.cash_session_id ?? null,
        installments: pay.installments ?? 1,
        tendered_amount: pay.tendered_amount ?? null,
        notes: pay.notes ?? null,
        card_fee_rate_percent: pay.card_fee_rate_percent ?? null,
        card_fee_amount: pay.card_fee_amount ?? null,
        net_amount: pay.net_amount ?? null,
        idempotency_key: deriveAllocationIdempotencyKey(
          opts.settleIdempotencyKey,
          pay.payment_transaction_id,
          receivableKey,
        ),
      });

      target.remaining = round2(target.remaining - amount);
      remainingPay = round2(remainingPay - amount);
    }

    if (remainingPay > BALANCE_EPSILON) {
      throw Object.assign(new Error('PAYMENT_EXCEEDS_BALANCE'), {
        status: 409,
        code: 'PAYMENT_EXCEEDS_BALANCE',
        remaining: remainingPay,
      });
    }
  }

  // Rateia taxa de cartão pelas alocações da mesma transação (última absorve arredondamento).
  return applyCardFeeSplit(plans, opts.payments);
}

function applyCardFeeSplit(
  plans: SettlementAllocationPlan[],
  payments: SettlementPaymentLineInput[],
): SettlementAllocationPlan[] {
  const byTx = new Map<string, SettlementPaymentLineInput>();
  for (const p of payments) byTx.set(p.payment_transaction_id, p);

  const result = plans.map((p) => ({ ...p }));
  const txIds = [...new Set(result.map((p) => p.payment_transaction_id))];

  for (const txId of txIds) {
    const src = byTx.get(txId);
    if (!src) continue;
    const feeTotal = Number(src.card_fee_amount ?? 0);
    const netTotal = Number(src.net_amount ?? 0);
    const amountTotal = round2(src.amount);
    if (feeTotal <= 0 && netTotal <= 0) continue;

    const parts = result.filter((p) => p.payment_transaction_id === txId);
    let feeAcc = 0;
    let netAcc = 0;
    for (let i = 0; i < parts.length; i++) {
      const isLast = i === parts.length - 1;
      const share = amountTotal > 0 ? parts[i].amount / amountTotal : 0;
      if (isLast) {
        parts[i].card_fee_amount = feeTotal > 0 ? round2(feeTotal - feeAcc) : null;
        parts[i].net_amount = netTotal > 0 ? round2(netTotal - netAcc) : null;
      } else {
        const feePart = feeTotal > 0 ? round2(feeTotal * share) : null;
        const netPart = netTotal > 0 ? round2(netTotal * share) : null;
        parts[i].card_fee_amount = feePart;
        parts[i].net_amount = netPart;
        feeAcc = round2(feeAcc + (feePart ?? 0));
        netAcc = round2(netAcc + (netPart ?? 0));
      }
      parts[i].card_fee_rate_percent = src.card_fee_rate_percent ?? null;
    }
  }
  return result;
}

/** UUID v5-like determinístico a partir de strings (md5 hex → uuid format). */
export function deriveAllocationIdempotencyKey(
  settleKey: string,
  paymentTransactionId: string,
  receivableKey: string,
): string {
  const h = createHash('md5').update(`${settleKey}:${paymentTransactionId}:${receivableKey}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}
