const BALANCE_EPSILON = 0.02;

export type ComandaHandoffDetail = {
  open_item_ids?: string[];
  active_receivable_ids?: string[];
  balance_due?: number;
};

function roundMoney2(n: number): number {
  return Math.round(n * 100) / 100;
}

export type ReceivableHeaderDiscountSource = {
  id?: string;
  status?: string | null;
  returned_amount?: number | null;
  cancel_rebill?: boolean | null;
  parent_receivable_id?: string | null;
  original_amount?: number | null;
  final_amount?: number | null;
  net_amount_at_sale?: number | null;
  header_discount_applied?: number | null;
};

/**
 * Calcula exatamente quanto do desconto de CABEÇALHO da comanda já foi consumido
 * nos recebíveis ativos (exclui recebíveis cancelados sem devolução, recebíveis
 * complementares, descontos por item — já abatidos em original_amount — e ajustes
 * manuais/devoluções posteriores).
 */
export function computeConsumedHeaderDiscountForReceivables(
  receivables: readonly ReceivableHeaderDiscountSource[],
  manualNonReturnAdjByReceivableId?: ReadonlyMap<string, number>,
): number {
  let consumed = 0;
  for (const r of receivables) {
    // Cancelado sem devolução não consome desconto de cabeçalho.
    if (String(r.status ?? '') === 'cancelled' && Number(r.returned_amount ?? 0) <= 0.009) {
      continue;
    }
    // Recebíveis complementares (pós-pagamento) nunca consomem desconto de cabeçalho original.
    if (r.parent_receivable_id) {
      continue;
    }
    const explicit = Number(r.header_discount_applied ?? 0);
    if (explicit > 0.001) {
      consumed = roundMoney2(consumed + explicit);
      continue;
    }
    // Fallback para recebíveis legados pré-migration 194: deriva de (original - net_at_sale)
    // descontando eventuais ajustes financeiros manuais (discount/credit/manual_adjustment).
    // Importante: header_discount_applied=0 após o backfill NÃO significa "desconto não usado".
    const orig = Number(r.original_amount ?? 0);
    const netAtSale =
      r.net_amount_at_sale != null
        ? Number(r.net_amount_at_sale)
        : roundMoney2(Number(r.final_amount ?? 0) + Number(r.returned_amount ?? 0));
    const manualAdj = r.id ? Number(manualNonReturnAdjByReceivableId?.get(r.id) ?? 0) : 0;
    const derived = roundMoney2(Math.max(0, orig - netAtSale - manualAdj));
    consumed = roundMoney2(consumed + derived);
  }
  return consumed;
}

/**
 * Piso anti–desconto fantasma para comandas históricas com backfill
 * `header_discount_applied = 0` (DEFAULT da migration 194).
 *
 * Se já existem recebíveis raiz ativos, o cabeçalho da comanda é > 0 e o derivado
 * (original − net) ainda resulta em 0 (desconto nunca gravado no recebível), assume
 * que o desconto pertence ao escopo já faturado — não reabre o pool para adicionais.
 */
export function floorConsumedHeaderDiscountForLegacyBackfill(opts: {
  consumedFromReceivables: number;
  headerDiscount: number;
  receivables: readonly ReceivableHeaderDiscountSource[];
  invoicedLinesTotal: number;
}): number {
  const header = roundMoney2(Math.max(0, Number(opts.headerDiscount ?? 0)));
  const consumed = roundMoney2(Math.max(0, Number(opts.consumedFromReceivables ?? 0)));
  if (header <= 0.001 || consumed + 0.001 >= header) return consumed;

  const roots = opts.receivables.filter((r) => {
    if (r.parent_receivable_id) return false;
    if (String(r.status ?? '') === 'cancelled' && Number(r.returned_amount ?? 0) <= 0.009) {
      return false;
    }
    return true;
  });
  if (roots.length === 0) return consumed;

  const anyExplicit = roots.some((r) => Number(r.header_discount_applied ?? 0) > 0.001);
  if (anyExplicit) return consumed;

  const invoiced = roundMoney2(Math.max(0, Number(opts.invoicedLinesTotal ?? 0)));
  if (invoiced <= 0.009) return consumed;

  // Ambíguo (hdr=0 em todos + derivado 0): não interpretar como "nada consumido".
  return header;
}

/**
 * Desconto de cabeçalho ainda aplicável às linhas em aberto.
 * Subtrai o desconto de cabeçalho já consumido nos recebíveis anteriores ativos,
 * evitando "desconto fantasma" ao reabrir comanda com adicionais ou vacina/vermífugo
 * e eliminando divergências de centavos em faturamentos parciais.
 */
export function openLinesHeaderDiscount(opts: {
  openLinesTotal: number;
  allLinesTotal: number;
  headerDiscount: number;
  openItemsCount: number;
  allItemsCount: number;
  consumedHeaderDiscount?: number;
  /** Quando faturando apenas um subconjunto dos itens abertos, total de todos os itens abertos. */
  allOpenLinesTotal?: number;
  allOpenItemsCount?: number;
}): number {
  const header = roundMoney2(Math.max(0, Number(opts.headerDiscount ?? 0)));
  const consumed = roundMoney2(Math.max(0, Number(opts.consumedHeaderDiscount ?? 0)));
  const remainingHeader = roundMoney2(Math.max(0, header - consumed));
  if (remainingHeader <= 0 || opts.openItemsCount <= 0) return 0;

  const open = roundMoney2(Math.max(0, Number(opts.openLinesTotal ?? 0)));
  if (open <= 0) return 0;

  // Se o desconto já consumido foi informado (ou todos os itens abertos estão neste escopo):
  // - Quando todos os itens abertos da comanda estão sendo fechados/avaliados, aplica o
  //   restante exato do desconto de cabeçalho (cap em open), sem ratear por itens já faturados.
  const totalOpenCount = opts.allOpenItemsCount ?? opts.openItemsCount;
  if (opts.consumedHeaderDiscount !== undefined) {
    if (opts.openItemsCount >= totalOpenCount) {
      return roundMoney2(Math.min(open, remainingHeader));
    }
    const poolOpen = roundMoney2(Math.max(0, Number(opts.allOpenLinesTotal ?? open)));
    if (poolOpen <= 0) return 0;
    return roundMoney2(Math.min(open, remainingHeader, (remainingHeader * open) / poolOpen));
  }

  // Compatibilidade com chamadores sem consumedHeaderDiscount:
  if (opts.openItemsCount >= opts.allItemsCount) {
    return roundMoney2(Math.min(remainingHeader, open));
  }
  const all = Math.max(0, Number(opts.allLinesTotal ?? 0));
  if (all <= 0) return 0;
  return roundMoney2(Math.min(open, remainingHeader, (remainingHeader * open) / all));
}

/**
 * Saldo cobrável: linhas abertas líquidas do desconto de cabeçalho remanescente + resíduo de recebíveis.
 * Corrige a divergência total_amount (com desconto) vs soma bruta das linhas.
 */
export function computeBalanceDueFromParts(opts: {
  openLinesTotal: number;
  allLinesTotal: number;
  headerDiscount: number;
  openItemsCount: number;
  allItemsCount: number;
  receivableResidual: number;
  consumedHeaderDiscount?: number;
}): number {
  const discount = openLinesHeaderDiscount(opts);
  const openNet = roundMoney2(Math.max(0, Number(opts.openLinesTotal ?? 0) - discount));
  return roundMoney2(openNet + Math.max(0, Number(opts.receivableResidual ?? 0)));
}

/** Handoff ao financeiro quando itens já foram faturados e ainda há saldo em recebíveis. */
export function canHandoffExistingReceivables(detail: ComandaHandoffDetail): boolean {
  return (
    (detail.open_item_ids ?? []).length === 0 &&
    (detail.active_receivable_ids ?? []).length > 0 &&
    Number(detail.balance_due ?? 0) > BALANCE_EPSILON
  );
}

/** Códigos estáveis de skip/falha no handoff leave_pending (UI + auto-close). */
export const LEAVE_PENDING_HANDOFF_CODES = [
  'ALREADY_HANDED_OFF',
  'COMANDA_NOT_OPEN',
  'NO_OPEN_ITEMS',
  'ZERO_AMOUNT',
  'SYNC_NOT_READY',
  'OPERATIONAL_NOT_READY',
  'COMMISSION_EXECUTOR_REQUIRED',
  'HANDOFF_ERROR',
] as const;

export type LeavePendingHandoffCode = (typeof LEAVE_PENDING_HANDOFF_CODES)[number];

const SKIPPABLE_HANDOFF_CODES = new Set<LeavePendingHandoffCode>([
  'ALREADY_HANDED_OFF',
  'NO_OPEN_ITEMS',
  'ZERO_AMOUNT',
  'SYNC_NOT_READY',
  'OPERATIONAL_NOT_READY',
]);

/** Erros de leave_pending sem valor a faturar — não devem falhar o lote/encerrar turno. */
export function isSkippableLeavePendingHandoffError(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes('não há itens em aberto para faturar') ||
    normalized.includes('não há itens em aberto para enviar ao financeiro') ||
    normalized.includes('nenhum recebível gerado (valores zerados)') ||
    normalized.includes('origem ainda não está pronta') ||
    normalized.includes('operação ainda não concluída')
  );
}

export function isSkippableLeavePendingHandoffCode(
  code: LeavePendingHandoffCode | string | null | undefined,
): boolean {
  if (!code) return false;
  return SKIPPABLE_HANDOFF_CODES.has(code as LeavePendingHandoffCode);
}

/** Formato curto para notes de auto-close: `abc12345:CODE:mensagem`. */
export function formatHandoffResultForNotes(opts: {
  comandaId: string;
  code?: string | null;
  error?: string | null;
}): string {
  const shortId = opts.comandaId.slice(0, 8);
  const code = opts.code?.trim() || 'HANDOFF_ERROR';
  const msg = (opts.error ?? '').replace(/\s+/g, ' ').trim();
  return msg ? `${shortId}:${code}:${msg}` : `${shortId}:${code}`;
}
