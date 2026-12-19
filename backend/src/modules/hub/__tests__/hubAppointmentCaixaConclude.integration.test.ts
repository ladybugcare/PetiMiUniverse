jest.mock('../../../config/supabase', () => require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule());
jest.mock('../../../middleware/authMiddleware', () =>
  require('../../../__tests__/helpers/authTestDouble').getAuthMiddlewareModule(),
);

import request from 'supertest';
import app from '../../../app';
import { configureSupabaseMock, getMockSupabaseClient } from '../../../__tests__/helpers/supabaseTestDouble';
import {
  boardingAppointment,
  emptyBoardingTables,
  TEST_APPOINTMENT_ID,
  TEST_CLINIC_ID,
  TEST_GUARDIAN_ID,
  TEST_PET_ID,
  TEST_UNIT_ID,
} from '../../../__tests__/helpers/fixtures/boarding';

function tables(status: string) {
  return {
    ...emptyBoardingTables(),
    units: [{ id: TEST_UNIT_ID, clinic_id: TEST_CLINIC_ID, name: 'Matriz', is_main: true }],
    hub_pets: [{ id: TEST_PET_ID, clinic_id: TEST_CLINIC_ID, size_tier: 'medio', deleted_at: null }],
    hub_guardians: [{ id: TEST_GUARDIAN_ID, clinic_id: TEST_CLINIC_ID, deleted_at: null }],
    hub_appointments: [
      boardingAppointment({
        status,
        appointment_kind: 'standard',
        title: 'Consulta',
        starts_at: '2026-11-27T14:00:00.000Z',
        ends_at: '2026-11-27T14:30:00.000Z',
      }),
    ],
    hub_appointment_services: [],
    hub_financial_adjustments: [],
    hub_comanda_events: [],
    hub_customer_package_balances: [],
    hub_package_redemptions: [],
    notifications: [],
    hub_comandas: [],
  };
}

describe('POST /api/hub/appointments/:id/caixa-conclude', () => {
  it('faz check-in e conclui a partir de confirmado numa única request', async () => {
    configureSupabaseMock({ tables: tables('confirmed') });

    const res = await request(app)
      .post(`/api/hub/appointments/${TEST_APPOINTMENT_ID}/caixa-conclude`)
      .send({ clinic_id: TEST_CLINIC_ID });

    expect(res.status).toBe(200);
    expect(res.body.final_status).toBe('done');
    expect(res.body.steps_applied).toEqual(['checked_in', 'done']);
    expect(res.body.appointment?.status).toBe('done');

    const appt = getMockSupabaseClient()._state.tables.hub_appointments?.find(
      (row) => row.id === TEST_APPOINTMENT_ID,
    );
    expect(appt?.status).toBe('done');
  });

  it('conclui direto quando já está em checked_in', async () => {
    configureSupabaseMock({ tables: tables('checked_in') });

    const res = await request(app)
      .post(`/api/hub/appointments/${TEST_APPOINTMENT_ID}/caixa-conclude`)
      .send({ clinic_id: TEST_CLINIC_ID });

    expect(res.status).toBe(200);
    expect(res.body.steps_applied).toEqual(['done']);
    expect(res.body.appointment?.status).toBe('done');
  });

  it('PATCH done a partir de confirmado continua bloqueado', async () => {
    configureSupabaseMock({ tables: tables('confirmed') });

    const res = await request(app)
      .patch(`/api/hub/appointments/${TEST_APPOINTMENT_ID}`)
      .send({ clinic_id: TEST_CLINIC_ID, status: 'done' });

    expect(res.status).toBe(400);
    expect(String(res.body.error ?? '')).toMatch(/Finalizado/i);
  });

  it('PATCH status-only faz check-in', async () => {
    configureSupabaseMock({ tables: tables('confirmed') });

    const res = await request(app)
      .patch(`/api/hub/appointments/${TEST_APPOINTMENT_ID}`)
      .send({ clinic_id: TEST_CLINIC_ID, status: 'checked_in' });

    expect(res.status).toBe(200);
    expect(res.body.appointment?.status).toBe('checked_in');
  });
});
