import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_DETAIL_SKIPPED_FIELDS,
  parseComandaDetailScope,
} from '../comandaCheckoutDetailScope';

describe('parseComandaDetailScope', () => {
  it('só o valor checkout ativa o recorte da gaveta', () => {
    expect(parseComandaDetailScope('checkout')).toBe('checkout');
    expect(parseComandaDetailScope('full')).toBe('full');
    expect(parseComandaDetailScope(undefined)).toBe('full');
    expect(parseComandaDetailScope('CHECKOUT')).toBe('full');
  });

  it('lista o que o checkout deixa de montar', () => {
    expect(CHECKOUT_DETAIL_SKIPPED_FIELDS).toContain('package_balances_by_item_id');
    expect(CHECKOUT_DETAIL_SKIPPED_FIELDS).toContain('events');
    expect(CHECKOUT_DETAIL_SKIPPED_FIELDS).toContain('payments');
  });
});
