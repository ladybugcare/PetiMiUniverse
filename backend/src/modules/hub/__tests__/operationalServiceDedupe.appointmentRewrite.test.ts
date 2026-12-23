/**
 * Fase 1A.3 — preservação de IDs da agenda quando a forma da lista não muda.
 */
jest.mock('../../../config/supabase', () => require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule());

import { configureSupabaseMock, getMockSupabaseClient } from '../../../__tests__/helpers/supabaseTestDouble';
import { rewriteAppointmentServicesPreservingIds } from '../hubReplaceAppointmentServices';

const APPOINTMENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc00c1';
const LINE_1 = 'dddddddd-dddd-4ddd-8ddd-dddddddd00c2';
const LINE_2 = 'dddddddd-dddd-4ddd-8ddd-dddddddd00c3';
const TYPE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa00c1';
const TYPE_B = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa00c2';

function lines() {
  return (getMockSupabaseClient()._state.tables.hub_appointment_services ?? []) as Array<Record<string, unknown>>;
}

describe('1A.3 rewrite da agenda preservando identidade', () => {
  beforeEach(() => {
    configureSupabaseMock({
      tables: {
        hub_appointment_services: [
          {
            id: LINE_1,
            appointment_id: APPOINTMENT_ID,
            hub_service_type_id: TYPE_A,
            duration_minutes: 30,
            order_index: 0,
            sale_amount_applied: 50,
          },
          {
            id: LINE_2,
            appointment_id: APPOINTMENT_ID,
            hub_service_type_id: TYPE_A,
            duration_minutes: 30,
            order_index: 1,
            sale_amount_applied: 50,
          },
        ],
      },
    });
  });

  it('atualiza preço e duração sem recriar IDs quando a forma permanece', async () => {
    const result = await rewriteAppointmentServicesPreservingIds(APPOINTMENT_ID, [
      {
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: TYPE_A,
        duration_minutes: 45,
        order_index: 0,
        sale_amount_applied: 70,
      },
      {
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: TYPE_A,
        duration_minutes: 45,
        order_index: 1,
        sale_amount_applied: 70,
      },
    ]);
    expect(result.error).toBeNull();
    expect(lines().map((r) => r.id).sort()).toEqual([LINE_1, LINE_2].sort());
    expect(lines().every((r) => Number(r.sale_amount_applied) === 70)).toBe(true);
    expect(lines().every((r) => Number(r.duration_minutes) === 45)).toBe(true);
  });

  it('inclusão de outro serviço continua substituindo as linhas', async () => {
    const result = await rewriteAppointmentServicesPreservingIds(APPOINTMENT_ID, [
      {
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: TYPE_A,
        duration_minutes: 30,
        order_index: 0,
        sale_amount_applied: 50,
      },
      {
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: TYPE_A,
        duration_minutes: 30,
        order_index: 1,
        sale_amount_applied: 50,
      },
      {
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: TYPE_B,
        duration_minutes: 20,
        order_index: 2,
        sale_amount_applied: 80,
      },
    ]);
    expect(result.error).toBeNull();
    expect(lines()).toHaveLength(3);
    expect(lines().some((r) => r.id === LINE_1)).toBe(false);
  });
});
