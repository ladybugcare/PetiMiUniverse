jest.mock('../../../config/supabase', () => require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule());

import { configureSupabaseMock, getMockSupabaseClient } from '../../../__tests__/helpers/supabaseTestDouble';
import {
  allowCheckoutBillTsFallback,
  billComandaCheckoutAtomic,
  buildCheckoutStockOuts,
} from '../hubCheckoutBill';

const CLINIC_ID = '11111111-1111-4111-8111-111111111111';
const COMANDA_ID = '22222222-2222-4222-8222-222222222222';
const ITEM_ID = '33333333-3333-4333-8333-333333333333';
const LOT_ID = '44444444-4444-4444-8444-444444444444';
const COMANDA_ITEM_ID = '55555555-5555-4555-8555-555555555555';
const UNIT_ID = '66666666-6666-4666-8666-666666666666';
const GUARDIAN_ID = '77777777-7777-4777-8777-777777777777';
const SOURCE_ID = '88888888-8888-4888-8888-888888888888';

describe('hubCheckoutBill', () => {
  const prevFallback = process.env.HUB_CHECKOUT_BILL_TS_FALLBACK;

  afterEach(() => {
    if (prevFallback === undefined) delete process.env.HUB_CHECKOUT_BILL_TS_FALLBACK;
    else process.env.HUB_CHECKOUT_BILL_TS_FALLBACK = prevFallback;
  });

  it('allowCheckoutBillTsFallback é true em test e false com HUB_CHECKOUT_BILL_TS_FALLBACK=0', () => {
    delete process.env.HUB_CHECKOUT_BILL_TS_FALLBACK;
    expect(allowCheckoutBillTsFallback()).toBe(true);
    process.env.HUB_CHECKOUT_BILL_TS_FALLBACK = '0';
    expect(allowCheckoutBillTsFallback()).toBe(false);
  });

  it('buildCheckoutStockOuts ignora vacina já baixada e exige lote em vacina cobrável', () => {
    const cost = new Map([[ITEM_ID, 12]]);
    expect(
      buildCheckoutStockOuts({
        comandaId: COMANDA_ID,
        costByItem: cost,
        items: [
          {
            id: COMANDA_ITEM_ID,
            item_kind: 'product',
            origin_type: 'vaccination',
            hub_inventory_item_id: ITEM_ID,
            hub_inventory_lot_id: LOT_ID,
            quantity: 1,
            description: 'Vacina',
          },
        ],
      }).stockOuts,
    ).toHaveLength(0);

    expect(
      buildCheckoutStockOuts({
        comandaId: COMANDA_ID,
        costByItem: cost,
        items: [
          {
            id: COMANDA_ITEM_ID,
            item_kind: 'product',
            origin_type: 'vaccination',
            hub_inventory_item_id: ITEM_ID,
            hub_inventory_lot_id: null,
            quantity: 1,
          },
        ],
      }).error,
    ).toMatch(/lote/i);

    const manual = buildCheckoutStockOuts({
      comandaId: COMANDA_ID,
      costByItem: cost,
      items: [
        {
          id: COMANDA_ITEM_ID,
          item_kind: 'product',
          origin_type: 'manual',
          hub_inventory_item_id: ITEM_ID,
          hub_inventory_lot_id: LOT_ID,
          quantity: 2,
          description: 'Shampoo',
        },
      ],
    });
    expect(manual.error).toBeUndefined();
    expect(manual.stockOuts).toEqual([
      expect.objectContaining({
        item_id: ITEM_ID,
        lot_id: LOT_ID,
        qty: 2,
        reference_id: COMANDA_ITEM_ID,
        reference_type: 'hub_comanda_item',
      }),
    ]);
  });

  it('billComandaCheckoutAtomic (fallback TS) grava recebível + sale_out juntos e reverte se estoque falhar', async () => {
    process.env.HUB_CHECKOUT_BILL_TS_FALLBACK = '1';
    configureSupabaseMock({
      tables: {
        hub_receivables: [],
        hub_receivable_lines: [],
        hub_stock_movements: [
          {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001',
            clinic_id: CLINIC_ID,
            item_id: ITEM_ID,
            lot_id: LOT_ID,
            movement_type: 'initial_in',
            qty: 1,
            created_at: '2026-01-01T00:00:00.000Z',
          },
        ],
        hub_inventory_lots: [
          {
            id: LOT_ID,
            clinic_id: CLINIC_ID,
            item_id: ITEM_ID,
            lot_code: 'L1',
            expiry_date: null,
          },
        ],
        hub_inventory_items: [
          {
            id: ITEM_ID,
            clinic_id: CLINIC_ID,
            name: 'Produto',
            cost_amount: 10,
            sale_amount: 20,
            deleted_at: null,
            active: true,
            unit_label: 'un',
            content_qty: null,
            content_unit: null,
            allow_fractional: false,
          },
        ],
      },
    });

    const ok = await billComandaCheckoutAtomic({
      clinicId: CLINIC_ID,
      comandaId: COMANDA_ID,
      createdByUserId: null,
      groups: [
        {
          source_id: SOURCE_ID,
          unit_id: UNIT_ID,
          guardian_id: GUARDIAN_ID,
          original_amount: 20,
          final_amount: 20,
          due_date: null,
          lines: [
            {
              comanda_item_id: COMANDA_ITEM_ID,
              line_kind: 'product',
              description: 'Produto',
              quantity: 1,
              unit_sale_amount: 20,
              unit_cost_amount: 10,
              line_total: 20,
              sort_order: 0,
              hub_inventory_item_id: ITEM_ID,
              hub_inventory_lot_id: LOT_ID,
            },
          ],
        },
      ],
      stockOuts: [
        {
          item_id: ITEM_ID,
          lot_id: LOT_ID,
          qty: 1,
          unit_cost: 10,
          notes: 'teste',
          reference_type: 'hub_comanda_item',
          reference_id: COMANDA_ITEM_ID,
        },
      ],
    });

    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    const state = getMockSupabaseClient()._state.tables;
    expect(state.hub_receivables).toHaveLength(1);
    expect(state.hub_receivable_lines).toHaveLength(1);
    expect(state.hub_stock_movements.filter((m) => m.movement_type === 'sale_out')).toHaveLength(1);

    // Segunda venda da mesma unidade: falha e não deixa recebível órfão
    const fail = await billComandaCheckoutAtomic({
      clinicId: CLINIC_ID,
      comandaId: COMANDA_ID,
      groups: [
        {
          source_id: '99999999-9999-4999-8999-999999999999',
          unit_id: UNIT_ID,
          guardian_id: GUARDIAN_ID,
          original_amount: 20,
          final_amount: 20,
          due_date: null,
          lines: [
            {
              comanda_item_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              line_kind: 'product',
              description: 'Produto',
              quantity: 1,
              unit_sale_amount: 20,
              line_total: 20,
              sort_order: 0,
              hub_inventory_item_id: ITEM_ID,
              hub_inventory_lot_id: LOT_ID,
            },
          ],
        },
      ],
      stockOuts: [
        {
          item_id: ITEM_ID,
          lot_id: LOT_ID,
          qty: 1,
          unit_cost: 10,
          notes: 'teste2',
          reference_type: 'hub_comanda_item',
          reference_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        },
      ],
    });
    expect(fail.ok).toBe(false);
    if (fail.ok) return;
    expect(fail.error).toMatch(/insuficiente/i);
    expect(getMockSupabaseClient()._state.tables.hub_receivables).toHaveLength(1);
    expect(
      getMockSupabaseClient()._state.tables.hub_stock_movements.filter((m) => m.movement_type === 'sale_out'),
    ).toHaveLength(1);
  });

  it('billComandaCheckoutAtomic sem fallback retorna 503 se RPC ausente', async () => {
    process.env.HUB_CHECKOUT_BILL_TS_FALLBACK = '0';
    configureSupabaseMock({ tables: {} });
    const result = await billComandaCheckoutAtomic({
      clinicId: CLINIC_ID,
      comandaId: COMANDA_ID,
      groups: [
        {
          source_id: SOURCE_ID,
          unit_id: UNIT_ID,
          guardian_id: null,
          original_amount: 10,
          final_amount: 10,
          due_date: null,
          lines: [
            {
              comanda_item_id: COMANDA_ITEM_ID,
              line_kind: 'manual',
              description: 'Serviço',
              quantity: 1,
              unit_sale_amount: 10,
              line_total: 10,
              sort_order: 0,
            },
          ],
        },
      ],
      stockOuts: [],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(503);
    expect(result.error).toMatch(/hub_checkout_comanda_bill/i);
  });
});
