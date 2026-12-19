/** Regras de pendência do caixa usadas na contagem, heal e notes de auto-close. */

export const CAIXA_PENDING_BALANCE_EPSILON = 0.02;

const SP_TZ = 'America/Sao_Paulo';

export function ymdSaoPauloFromIso(iso?: string | Date | null): string {
  const d = iso instanceof Date ? iso : iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) {
    return new Date().toLocaleDateString('en-CA', { timeZone: SP_TZ });
  }
  return d.toLocaleDateString('en-CA', { timeZone: SP_TZ });
}

export function isOpenComandaPendingCaixaCount(input: {
  status?: unknown;
  finance_handoff_at?: unknown;
  balance_due: number;
  scopesCaixa?: boolean | null;
}): boolean {
  if (String(input.status ?? '') !== 'aberta') return false;
  if (input.finance_handoff_at) return false;
  if (!(Number(input.balance_due) > CAIXA_PENDING_BALANCE_EPSILON)) return false;
  if (input.scopesCaixa === false) return false;
  return true;
}

export function shouldHealStaleEmptyZeroComanda(input: {
  status?: unknown;
  origin_type?: unknown;
  total_amount?: unknown;
  itemCount: number;
  chargeableItemCount?: number;
  activeReceivableCount: number;
  opened_at?: unknown;
  todayYmd?: string;
}): boolean {
  if (String(input.status ?? '') !== 'aberta') return false;
  if (Number(input.total_amount ?? 0) > CAIXA_PENDING_BALANCE_EPSILON) return false;
  const chargeableItems = input.chargeableItemCount ?? input.itemCount;
  if (chargeableItems > 0) return false;
  if (input.activeReceivableCount > 0) return false;
  const origin = String(input.origin_type ?? '');
  if (origin && origin !== 'manual') return false;
  const opened = input.opened_at ? ymdSaoPauloFromIso(String(input.opened_at)) : null;
  if (!opened) return false;
  const today = input.todayYmd ?? ymdSaoPauloFromIso();
  return opened < today;
}

export type OrphanHandoffAction = 'none' | 'release_to_caixa' | 'void_sale';

export function resolveOrphanHandoffAction(input: {
  status?: unknown;
  finance_handoff_at?: unknown;
  chargeableReceivableCount: number;
  receivableCount: number;
  hasReissueCancel: boolean;
}): OrphanHandoffAction {
  if (String(input.status ?? '') !== 'aberta') return 'none';
  if (!input.finance_handoff_at) return 'none';
  if (input.chargeableReceivableCount > 0) return 'none';
  if (input.hasReissueCancel) return 'release_to_caixa';
  if (input.receivableCount > 0) return 'void_sale';
  return 'release_to_caixa';
}

export function formatLeftoverChargeableHandoffNote(input: {
  count: number;
  total: number;
  ids?: string[];
}): string | null {
  if (input.count <= 0) return null;
  const ids = (input.ids ?? []).map((id) => id.slice(0, 8)).filter(Boolean);
  const idPart = ids.length > 0 ? ` (${ids.join(', ')})` : '';
  const totalPart =
    input.total > CAIXA_PENDING_BALANCE_EPSILON
      ? ` — R$ ${input.total.toFixed(2).replace('.', ',')}`
      : '';
  const label = input.count === 1 ? 'comanda cobrável permaneceu aberta' : 'comandas cobráveis permaneceram abertas';
  return `${input.count} ${label} no caixa após o handoff${idPart}${totalPart}`;
}
