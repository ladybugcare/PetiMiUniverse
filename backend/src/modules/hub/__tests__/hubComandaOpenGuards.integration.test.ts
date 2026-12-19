jest.mock('../../../config/supabase', () => require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule());
jest.mock('../../../middleware/authMiddleware', () =>
  require('../../../__tests__/helpers/authTestDouble').getAuthMiddlewareModule(),
);

import request from 'supertest';
import app from '../../../app';
import { configureSupabaseMock } from '../../../__tests__/helpers/supabaseTestDouble';
import {
  boardingAppointment,
  emptyBoardingTables,
  hotelServiceType,
  TEST_APPOINTMENT_ID,
  TEST_CLINIC_ID,
  TEST_GUARDIAN_ID,
  TEST_HOTEL_SERVICE_TYPE_ID,
  TEST_PET_ID,
  TEST_UNIT_ID,
} from '../../../__tests__/helpers/fixtures/boarding';
import { originAlreadyHasCharge } from '../hubComandaOpenGuards';

const OTHER_APPOINTMENT_ID = '77777777-7777-4777-8777-777777777778';
const SESSION_ID = 'abababab-abab-4aba-8aba-abababababab';

function billedAppointmentFixture(overrides: Record<string, unknown> = {}) {
  return {
    tables: {
      ...emptyBoardingTables(),
      hub_service_types: [hotelServiceType()],
      hub_appointments: [
        boardingAppointment({ status: 'done' }),
        boardingAppointment({
          id: OTHER_APPOINTMENT_ID,
          title: 'Outro atendimento',
          status: 'done',
        }),
      ],
      hub_appointment_services: [
        {
          id: 'svc-hotel-1',
          appointment_id: TEST_APPOINTMENT_ID,
          hub_service_type_id: TEST_HOTEL_SERVICE_TYPE_ID,
          sale_amount_applied: 150,
          order_index: 0,
        },
      ],
      hub_receivables: [
        {
          id: 'rec-billed-1',
          clinic_id: TEST_CLINIC_ID,
          source_type: 'appointment',
          source_id: TEST_APPOINTMENT_ID,
          status: 'paid',
          deleted_at: null,
          comanda_id: null,
        },
      ],
      ...overrides,
    },
  };
}

describe('guardas de abertura de comanda', () => {
  it('detecta cobrança só da origem pedida, sem depender de outras origens da clínica', async () => {
    configureSupabaseMock(billedAppointmentFixture());
    await expect(originAlreadyHasCharge(TEST_CLINIC_ID, 'appointment', TEST_APPOINTMENT_ID)).resolves.toBe(true);
    await expect(originAlreadyHasCharge(TEST_CLINIC_ID, 'appointment', OTHER_APPOINTMENT_ID)).resolves.toBe(false);
  });

  it('bloqueia abrir comanda quando a origem já tem cobrança', async () => {
    configureSupabaseMock(billedAppointmentFixture());
    const res = await request(app).post('/api/hub/comandas/open').send({
      clinic_id: TEST_CLINIC_ID,
      origin_type: 'appointment',
      origin_id: TEST_APPOINTMENT_ID,
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Já existe cobrança/);
  });

  it('alias de banho herda a cobrança do agendamento', async () => {
    configureSupabaseMock(
      billedAppointmentFixture({
        hub_grooming_sessions: [
          {
            id: SESSION_ID,
            clinic_id: TEST_CLINIC_ID,
            hub_appointment_id: TEST_APPOINTMENT_ID,
            unit_id: TEST_UNIT_ID,
            guardian_id: TEST_GUARDIAN_ID,
            pet_id: TEST_PET_ID,
            grooming_stage: 'closed',
            deleted_at: null,
          },
        ],
      }),
    );
    await expect(originAlreadyHasCharge(TEST_CLINIC_ID, 'grooming_session', SESSION_ID)).resolves.toBe(true);
  });

  it('POST /comandas/open devolve o recorte de checkout por padrão', async () => {
    configureSupabaseMock({
      tables: {
        ...emptyBoardingTables(),
        hub_service_types: [hotelServiceType()],
        hub_appointments: [boardingAppointment({ status: 'done' })],
        hub_appointment_services: [
          {
            id: 'svc-hotel-1',
            appointment_id: TEST_APPOINTMENT_ID,
            hub_service_type_id: TEST_HOTEL_SERVICE_TYPE_ID,
            sale_amount_applied: 150,
            order_index: 0,
            hub_service_types: { name: 'Hotel', sale_amount: 150 },
          },
        ],
      },
    });

    const res = await request(app).post('/api/hub/comandas/open').send({
      clinic_id: TEST_CLINIC_ID,
      origin_type: 'appointment',
      origin_id: TEST_APPOINTMENT_ID,
    });
    expect(res.status).toBe(201);
    expect(res.body.comanda?.id).toBeTruthy();
    expect(res.body.events).toEqual([]);
    expect(res.body.payments).toEqual([]);
    expect(res.body.package_balances_by_item_id).toEqual({});
  });
});
