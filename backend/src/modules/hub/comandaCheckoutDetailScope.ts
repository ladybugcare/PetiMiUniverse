/** Recorte do detalhe da comanda para a gaveta de checkout. */
export type HubComandaDetailScope = 'full' | 'checkout';

export function parseComandaDetailScope(raw: unknown): HubComandaDetailScope {
  return raw === 'checkout' ? 'checkout' : 'full';
}

/** Campos caros que a gaveta de checkout não lê. */
export const CHECKOUT_DETAIL_SKIPPED_FIELDS = [
  'package_balances_by_item_id',
  'events',
  'payments',
  'allowed_guardians',
  'pending_price_approvals',
  'historical_integrity_flags',
  'returned_item_ids',
  'card_fee_totals',
] as const;
