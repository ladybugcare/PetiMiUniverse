jest.mock('../../../config/supabase', () =>
  require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule(),
);
jest.mock('../../../middleware/authMiddleware', () =>
  require('../../../__tests__/helpers/authTestDouble').getAuthMiddlewareModule(),
);
jest.mock('../hubSubscriptionService', () => {
  const actual = jest.requireActual('../hubSubscriptionService');
  return {
    ...actual,
    getClinicEntitlementSnapshot: jest.fn().mockResolvedValue({
      status: 'active',
      is_beta: true,
      base_plan_slug: 'beta',
      enabled_modules: ['hub_core', 'clinic', 'grooming', 'boarding'],
      disabled_operational_areas: [],
      max_units: null,
      max_users: null,
      access_mode: 'full',
    }),
  };
});

import request from 'supertest';
import app from '../../../app';
import { configureSupabaseMock, getMockSupabaseClient } from '../../../__tests__/helpers/supabaseTestDouble';

const CLINIC_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001';
const PET_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0002';
const ENCOUNTER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0003';
const ITEM_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0004';
const LOT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0005';

function dewormingFixture(stockQty: number, expiryDate = '2027-06-01', itemKind = 'medication') {
  configureSupabaseMock({
    tables: {
      hub_pets: [
        {
          id: PET_ID,
          clinic_id: CLINIC_ID,
          name: 'Rex',
          deleted_at: null,
          deceased_at: null,
          death_invalidated_at: null,
        },
      ],
      hub_encounters: [
        {
          id: ENCOUNTER_ID,
          clinic_id: CLINIC_ID,
          pet_id: PET_ID,
          status: 'in_progress',
          deleted_at: null,
        },
      ],
      hub_inventory_items: [
        {
          id: ITEM_ID,
          clinic_id: CLINIC_ID,
          name: 'Drontal',
          item_kind: itemKind,
          sale_amount: 85,
          cost_amount: 20,
          deleted_at: null,
          active: true,
        },
      ],
      hub_inventory_lots: [
        {
          id: LOT_ID,
          clinic_id: CLINIC_ID,
          item_id: ITEM_ID,
          lot_code: 'V001',
          expiry_date: expiryDate,
          received_at: '2026-01-01',
        },
      ],
      hub_stock_movements:
        stockQty > 0
          ? [
              {
                id: 'ffffffff-ffff-4fff-8fff-ffffffffff01',
                clinic_id: CLINIC_ID,
                item_id: ITEM_ID,
                lot_id: LOT_ID,
                movement_type: 'purchase_in',
                qty: stockQty,
              },
            ]
          : [],
      hub_deworming_records: [],
      hub_clinical_timeline_events: [],
    },
  });
}

describe('API clínica — vermifugação com estoque', () => {
  it('POST /clinical/dewormings aplica vermífugo, baixa estoque e grava preço', async () => {
    dewormingFixture(3);
    const res = await request(app)
      .post('/api/hub/clinical/dewormings')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        product_name: 'Drontal',
        administered_at: '2026-09-01',
        hub_inventory_item_id: ITEM_ID,
        hub_inventory_lot_id: LOT_ID,
      });

    expect(res.status).toBe(201);
    expect(res.body.deworming.stock_movement_id).toBeTruthy();
    expect(res.body.deworming.price).toBe(85);
    expect(res.body.deworming.hub_inventory_item_id).toBe(ITEM_ID);

    const client = getMockSupabaseClient();
    const movements = client._state.tables.hub_stock_movements ?? [];
    expect(movements.some((m) => m.movement_type === 'encounter_out')).toBe(true);
  });

  it('POST /clinical/dewormings rejeita item que não é medication', async () => {
    dewormingFixture(3, '2027-06-01', 'vaccine');
    const res = await request(app)
      .post('/api/hub/clinical/dewormings')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        product_name: 'Drontal',
        administered_at: '2026-09-01',
        hub_inventory_item_id: ITEM_ID,
        hub_inventory_lot_id: LOT_ID,
      });

    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/medicamento/i);
  });

  it('POST /clinical/dewormings retorna 400 sem saldo e não mantém registro', async () => {
    dewormingFixture(0);
    const res = await request(app)
      .post('/api/hub/clinical/dewormings')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        product_name: 'Drontal',
        administered_at: '2026-09-01',
        hub_inventory_item_id: ITEM_ID,
        hub_inventory_lot_id: LOT_ID,
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/insuficiente|lote/i);

    const client = getMockSupabaseClient();
    expect(client._state.tables.hub_deworming_records ?? []).toHaveLength(0);
  });
});
