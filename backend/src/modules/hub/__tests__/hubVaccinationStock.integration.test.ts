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
import { reversePreventiveRecordsForEncounter } from '../hubPreventiveReversal';

const CLINIC_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001';
const PET_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0002';
const ENCOUNTER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0003';
const ITEM_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0004';
const LOT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0005';

function vaccinationFixture(stockQty: number, expiryDate = '2027-06-01') {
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
          name: 'Vacina Raiva',
          sale_amount: 120,
          cost_amount: 16,
          deleted_at: null,
          active: true,
        },
      ],
      hub_inventory_lots: [
        {
          id: LOT_ID,
          clinic_id: CLINIC_ID,
          item_id: ITEM_ID,
          lot_code: 'L001',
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
      hub_vaccination_records: [],
      hub_deworming_records: [],
      hub_comandas: [],
      hub_comanda_items: [],
      hub_receivable_lines: [],
      hub_clinical_timeline_events: [],
    },
  });
}

async function applyVaccine(): Promise<string> {
  const res = await request(app)
    .post('/api/hub/clinical/vaccinations')
    .send({
      clinic_id: CLINIC_ID,
      pet_id: PET_ID,
      hub_encounter_id: ENCOUNTER_ID,
      vaccine_name: 'Vacina Raiva',
      administered_at: '2026-09-01',
      source: 'in_clinic',
      hub_inventory_item_id: ITEM_ID,
      hub_inventory_lot_id: LOT_ID,
    });
  expect(res.status).toBe(201);
  return res.body.vaccination.id as string;
}

describe('API clínica — vacinação com estoque', () => {
  it('POST /clinical/vaccinations aplica vacina, baixa estoque e grava preço', async () => {
    vaccinationFixture(3);
    const res = await request(app)
      .post('/api/hub/clinical/vaccinations')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        vaccine_name: 'Vacina Raiva',
        administered_at: '2026-09-01',
        source: 'in_clinic',
        hub_inventory_item_id: ITEM_ID,
        hub_inventory_lot_id: LOT_ID,
      });

    expect(res.status).toBe(201);
    expect(res.body.vaccination.stock_movement_id).toBeTruthy();
    expect(res.body.vaccination.price).toBe(120);
    expect(res.body.vaccination.hub_inventory_item_id).toBe(ITEM_ID);

    const client = getMockSupabaseClient();
    const movements = client._state.tables.hub_stock_movements ?? [];
    expect(movements.some((m) => m.movement_type === 'encounter_out')).toBe(true);
  });

  it('POST /clinical/vaccinations retorna 400 sem lote quando há item de estoque', async () => {
    vaccinationFixture(3);
    const res = await request(app)
      .post('/api/hub/clinical/vaccinations')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        vaccine_name: 'Vacina Raiva',
        administered_at: '2026-09-01',
        source: 'in_clinic',
        hub_inventory_item_id: ITEM_ID,
      });

    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/lote/i);

    const client = getMockSupabaseClient();
    expect(client._state.tables.hub_vaccination_records ?? []).toHaveLength(0);
  });

  it('POST /clinical/vaccinations retorna 400 com lote vencido', async () => {
    vaccinationFixture(3, '2020-01-01');
    const res = await request(app)
      .post('/api/hub/clinical/vaccinations')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        vaccine_name: 'Vacina Raiva',
        administered_at: '2026-09-01',
        source: 'in_clinic',
        hub_inventory_item_id: ITEM_ID,
        hub_inventory_lot_id: LOT_ID,
      });

    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/vencido/i);

    const client = getMockSupabaseClient();
    expect(client._state.tables.hub_vaccination_records ?? []).toHaveLength(0);
  });

  it('POST /clinical/vaccinations retorna 400 sem saldo e não mantém registro', async () => {
    vaccinationFixture(0);
    const res = await request(app)
      .post('/api/hub/clinical/vaccinations')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        vaccine_name: 'Vacina Raiva',
        administered_at: '2026-09-01',
        source: 'in_clinic',
        hub_inventory_item_id: ITEM_ID,
        hub_inventory_lot_id: LOT_ID,
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/insuficiente|lote/i);

    const client = getMockSupabaseClient();
    expect(client._state.tables.hub_vaccination_records ?? []).toHaveLength(0);
  });

  it('POST /clinical/vaccinations externa não exige estoque', async () => {
    vaccinationFixture(0);
    const res = await request(app)
      .post('/api/hub/clinical/vaccinations')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        vaccine_name: 'Vacina externa',
        administered_at: '2026-09-01',
        source: 'external',
        batch_number: 'EXT-001',
      });

    expect(res.status).toBe(201);
    expect(res.body.vaccination.source).toBe('external');
    expect(res.body.vaccination.stock_movement_id).toBeNull();
  });

  it('POST /clinical/vaccinations na clínica sem item de estoque retorna 400', async () => {
    vaccinationFixture(3);
    const res = await request(app)
      .post('/api/hub/clinical/vaccinations')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        vaccine_name: 'Vacina sem estoque',
        administered_at: '2026-09-01',
        source: 'in_clinic',
      });

    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/estoque/i);
    const client = getMockSupabaseClient();
    expect(client._state.tables.hub_vaccination_records ?? []).toHaveLength(0);
  });
});

describe('API clínica — estorno de vacina e vermífugo', () => {
  it('POST /clinical/vaccinations/:id/reverse com stock_disposition=entry_error devolve o estoque 1x, faz soft delete e é idempotente', async () => {
    vaccinationFixture(3);
    const vaccinationId = await applyVaccine();
    const idemKey = 'cccccccc-1111-4000-8000-000000000001';

    const res = await request(app)
      .post(`/api/hub/clinical/vaccinations/${vaccinationId}/reverse`)
      .send({
        clinic_id: CLINIC_ID,
        stock_disposition: 'entry_error',
        idempotency_key: idemKey,
        reason: 'Lançamento duplicado antes de aplicar',
      });

    expect(res.status).toBe(200);
    expect(res.body.stock_disposition).toBe('entry_error');
    expect(res.body.stock_restored).toBe(true);
    expect(res.body.already_reversed).toBe(false);

    const client = getMockSupabaseClient();
    const record = (client._state.tables.hub_vaccination_records ?? []).find((r) => r.id === vaccinationId);
    expect(record?.deleted_at).toBeTruthy();
    const restocks = (client._state.tables.hub_stock_movements ?? []).filter(
      (m) => m.movement_type === 'adjustment_in' && m.reference_type === 'hub_vaccination_reversed',
    );
    expect(restocks).toHaveLength(1);
    expect(Number(restocks[0].qty)).toBe(1);

    // Retry com mesma chave + mesmo payload -> replay idempotente sem duplicar reposição
    const replay = await request(app)
      .post(`/api/hub/clinical/vaccinations/${vaccinationId}/reverse`)
      .send({
        clinic_id: CLINIC_ID,
        stock_disposition: 'entry_error',
        idempotency_key: idemKey,
        reason: 'Lançamento duplicado antes de aplicar',
      });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);

    // Nova chave no mesmo registro já estornado -> already_reversed=true, sem duplicar reposição
    const again = await request(app)
      .post(`/api/hub/clinical/vaccinations/${vaccinationId}/reverse`)
      .send({
        clinic_id: CLINIC_ID,
        stock_disposition: 'entry_error',
        idempotency_key: 'cccccccc-1111-4000-8000-000000000002',
      });
    expect(again.status).toBe(200);
    expect(again.body.already_reversed).toBe(true);
    expect(
      (client._state.tables.hub_stock_movements ?? []).filter(
        (m) => m.movement_type === 'adjustment_in' && m.reference_type === 'hub_vaccination_reversed',
      ),
    ).toHaveLength(1);
  });

  it('POST /clinical/vaccinations/:id/reverse (applied/default e unsellable) NÃO devolve dose ao estoque vendável', async () => {
    vaccinationFixture(3);
    const vaxAppliedId = await applyVaccine();
    const resApplied = await request(app)
      .post(`/api/hub/clinical/vaccinations/${vaxAppliedId}/reverse`)
      .send({
        clinic_id: CLINIC_ID,
        idempotency_key: 'cccccccc-1111-4000-8000-000000000003',
        reason: 'Cortesia após aplicação efetiva',
      });
    expect(resApplied.status).toBe(200);
    expect(resApplied.body.stock_disposition).toBe('applied');
    expect(resApplied.body.stock_restored).toBe(false);

    const vaxUnsellableId = await applyVaccine();
    const resUnsellable = await request(app)
      .post(`/api/hub/clinical/vaccinations/${vaxUnsellableId}/reverse`)
      .send({
        clinic_id: CLINIC_ID,
        stock_disposition: 'unsellable',
        idempotency_key: 'cccccccc-1111-4000-8000-000000000004',
        reason: 'Ampola quebrada no preparo',
      });
    expect(resUnsellable.status).toBe(200);
    expect(resUnsellable.body.stock_disposition).toBe('unsellable');
    expect(resUnsellable.body.stock_restored).toBe(false);

    const client = getMockSupabaseClient();
    const restocks = (client._state.tables.hub_stock_movements ?? []).filter(
      (m) => m.movement_type === 'adjustment_in' && m.reference_type === 'hub_vaccination_reversed',
    );
    expect(restocks).toHaveLength(0);
  });

  it('POST /clinical/vaccinations/:id/reverse bloqueia (409) quando a cobrança já foi faturada', async () => {
    vaccinationFixture(3);
    const vaccinationId = await applyVaccine();
    const client = getMockSupabaseClient();
    client._state.tables.hub_comanda_items.push({
      id: 'cccccccc-0000-4000-8000-000000000001',
      clinic_id: CLINIC_ID,
      comanda_id: 'cccccccc-0000-4000-8000-000000000002',
      origin_type: 'vaccination',
      origin_id: vaccinationId,
    });
    client._state.tables.hub_receivable_lines.push({
      id: 'cccccccc-0000-4000-8000-000000000003',
      comanda_item_id: 'cccccccc-0000-4000-8000-000000000001',
      covers_comanda_item: true,
    });

    const res = await request(app)
      .post(`/api/hub/clinical/vaccinations/${vaccinationId}/reverse`)
      .send({
        clinic_id: CLINIC_ID,
        stock_disposition: 'entry_error',
        idempotency_key: 'cccccccc-1111-4000-8000-000000000005',
      });

    expect(res.status).toBe(409);
    expect(String(res.body.error)).toMatch(/Financeiro/i);
    const record = (client._state.tables.hub_vaccination_records ?? []).find((r) => r.id === vaccinationId);
    expect(record?.deleted_at ?? null).toBeNull();
    expect(
      (client._state.tables.hub_stock_movements ?? []).some((m) => m.movement_type === 'adjustment_in'),
    ).toBe(false);
  });

  it('reversePreventiveRecordsForEncounter por padrão (applied) estorna sem devolver estoque vendável; com entry_error devolve', async () => {
    vaccinationFixture(3);
    const vaccinationId = await applyVaccine();

    const resultDefault = await reversePreventiveRecordsForEncounter({
      clinicId: CLINIC_ID,
      encounterId: ENCOUNTER_ID,
    });

    expect(resultDefault).toEqual({ ok: true, reversed: 1 });
    const client = getMockSupabaseClient();
    const record = (client._state.tables.hub_vaccination_records ?? []).find((r) => r.id === vaccinationId);
    expect(record?.deleted_at).toBeTruthy();
    expect(
      (client._state.tables.hub_stock_movements ?? []).some(
        (m) => m.movement_type === 'adjustment_in' && m.reference_id === vaccinationId,
      ),
    ).toBe(false);

    // Rollback técnico explícito (entry_error): devolve ao estoque vendável
    const vax2 = await applyVaccine();
    const resultEntryError = await reversePreventiveRecordsForEncounter({
      clinicId: CLINIC_ID,
      encounterId: ENCOUNTER_ID,
      stockDisposition: 'entry_error',
    });
    expect(resultEntryError).toEqual({ ok: true, reversed: 1 });
    expect(
      (client._state.tables.hub_stock_movements ?? []).some(
        (m) => m.movement_type === 'adjustment_in' && m.reference_id === vax2,
      ),
    ).toBe(true);
  });

  it('reversePreventiveRecordsForEncounter não estorna nada se alguma aplicação já foi faturada', async () => {
    vaccinationFixture(3);
    const vaccinationId = await applyVaccine();
    const client = getMockSupabaseClient();
    client._state.tables.hub_comanda_items.push({
      id: 'cccccccc-0000-4000-8000-000000000011',
      clinic_id: CLINIC_ID,
      comanda_id: 'cccccccc-0000-4000-8000-000000000012',
      origin_type: 'vaccination',
      origin_id: vaccinationId,
    });
    client._state.tables.hub_receivable_lines.push({
      id: 'cccccccc-0000-4000-8000-000000000013',
      comanda_item_id: 'cccccccc-0000-4000-8000-000000000011',
    });

    const result = await reversePreventiveRecordsForEncounter({
      clinicId: CLINIC_ID,
      encounterId: ENCOUNTER_ID,
    });

    expect(result.ok).toBe(false);
    const record = (client._state.tables.hub_vaccination_records ?? []).find((r) => r.id === vaccinationId);
    expect(record?.deleted_at ?? null).toBeNull();
  });

  it('POST /clinical/dewormings externo (carteirinha) não baixa estoque nem exige item', async () => {
    vaccinationFixture(3);
    const res = await request(app)
      .post('/api/hub/clinical/dewormings')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        product_name: 'Drontal Plus',
        administered_at: '2026-09-01',
        source: 'external',
      });

    expect(res.status).toBe(201);
    expect(res.body.deworming.source).toBe('external');
    expect(res.body.deworming.stock_movement_id).toBeNull();
    expect(res.body.billable).toBe(false);
    const client = getMockSupabaseClient();
    expect(
      (client._state.tables.hub_stock_movements ?? []).some((m) => m.movement_type === 'encounter_out'),
    ).toBe(false);
  });

  it('POST /clinical/dewormings na clínica sem item/lote retorna 400', async () => {
    vaccinationFixture(3);
    const res = await request(app)
      .post('/api/hub/clinical/dewormings')
      .send({
        clinic_id: CLINIC_ID,
        pet_id: PET_ID,
        hub_encounter_id: ENCOUNTER_ID,
        product_name: 'Drontal Plus',
        administered_at: '2026-09-01',
      });

    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/estoque/i);
  });
});
