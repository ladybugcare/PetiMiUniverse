import { describe, expect, it } from 'vitest';
import { computeOriginDivergence } from '../comandaSettlementOriginDivergence';

const R = 'aaaaaaaa-0000-0000-0000-000000000001';

function item(partial: Record<string, unknown>) {
  return { id: 'i1', quantity: 1, unit_amount: 100, origin_type: 'appointment_service', origin_id: R, ...partial };
}

describe('computeOriginDivergence', () => {
  it('sem divergência quando qtd e valor batem', () => {
    const out = computeOriginDivergence({
      items: [item({})],
      invoicedItemIds: new Set(['i1']),
      desiredLines: [{ origin_type: 'appointment_service', origin_id: R, quantity: 1, unit_amount: 100 }],
    });
    expect(out).toEqual([]);
  });

  it('avisa quando item faturado difere em valor unitário', () => {
    const out = computeOriginDivergence({
      items: [item({})],
      invoicedItemIds: new Set(['i1']),
      desiredLines: [{ origin_type: 'appointment_service', origin_id: R, quantity: 1, unit_amount: 120 }],
    });
    expect(out).toHaveLength(1);
    expect(out[0].origin_key).toBe(`appointment_service:${R}`);
    expect(out[0].message).toMatch(/valor unitário/);
  });

  it('ignora itens não faturados e origens que sumiram do snapshot', () => {
    expect(
      computeOriginDivergence({
        items: [item({})],
        invoicedItemIds: new Set(),
        desiredLines: [{ origin_type: 'appointment_service', origin_id: R, quantity: 2, unit_amount: 100 }],
      }),
    ).toEqual([]);
    expect(
      computeOriginDivergence({
        items: [item({})],
        invoicedItemIds: new Set(['i1']),
        desiredLines: [],
      }),
    ).toEqual([]);
  });

  it('linha de ajuste cobrindo o delta não gera falso positivo (diárias)', () => {
    const out = computeOriginDivergence({
      items: [
        item({ origin_type: 'boarding_reservation', quantity: 3 }),
        item({ id: 'i2', origin_type: 'boarding_reservation_adjustment', quantity: 2 }),
      ],
      invoicedItemIds: new Set(['i1']),
      desiredLines: [{ origin_type: 'boarding_reservation', origin_id: R, quantity: 5, unit_amount: 100 }],
    });
    expect(out).toEqual([]);
  });
});
