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
import {
  TEST_CLINIC_ID,
  TEST_GUARDIAN_ID,
  TEST_PET_ID,
  TEST_UNIT_ID,
} from '../../../__tests__/helpers/mockAuth';

const OPEN_ENCOUNTER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0e01';
const SLOT_APPOINTMENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0e02';
const OPEN_APPOINTMENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0e03';
const CASE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0e04';
const HOSP_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0e05';
const SERVICE_TYPE_ID = 'ffffffff-ffff-4fff-8fff-ffffffff0e06';

function baseTables(extra: Record<string, unknown[]> = {}) {
  return {
    units: [{ id: TEST_UNIT_ID, clinic_id: TEST_CLINIC_ID, name: 'Matriz', is_main: true, active: true }],
    hub_pets: [
      {
        id: TEST_PET_ID,
        clinic_id: TEST_CLINIC_ID,
        name: 'Luna',
        deleted_at: null,
        deceased_at: null,
        death_invalidated_at: null,
      },
    ],
    hub_guardians: [{ id: TEST_GUARDIAN_ID, clinic_id: TEST_CLINIC_ID, deleted_at: null }],
    hub_pet_guardians: [
      { id: 'pg-1', pet_id: TEST_PET_ID, guardian_id: TEST_GUARDIAN_ID, role: 'primary' },
    ],
    hub_service_types: [
      {
        id: SERVICE_TYPE_ID,
        clinic_id: TEST_CLINIC_ID,
        service_group: 'clinica',
        name: 'Consulta',
        deleted_at: null,
      },
    ],
    hub_encounters: [
      {
        id: OPEN_ENCOUNTER_ID,
        clinic_id: TEST_CLINIC_ID,
        unit_id: TEST_UNIT_ID,
        pet_id: TEST_PET_ID,
        guardian_id: TEST_GUARDIAN_ID,
        hub_appointment_id: OPEN_APPOINTMENT_ID,
        hub_case_id: CASE_ID,
        status: 'in_progress',
        chief_complaint: 'Tosse',
        summary_notes: null,
        anamnesis: {},
        physical_exam: {},
        diagnosis: {},
        started_at: '2026-12-17T14:00:00.000Z',
        deleted_at: null,
      },
    ],
    hub_appointments: [
      {
        id: OPEN_APPOINTMENT_ID,
        clinic_id: TEST_CLINIC_ID,
        pet_id: TEST_PET_ID,
        guardian_id: TEST_GUARDIAN_ID,
        status: 'in_progress',
        appointment_kind: 'standard',
        title: 'Consulta aberta',
        starts_at: '2026-12-17T14:00:00.000Z',
        deleted_at: null,
      },
      {
        id: SLOT_APPOINTMENT_ID,
        clinic_id: TEST_CLINIC_ID,
        unit_id: TEST_UNIT_ID,
        pet_id: TEST_PET_ID,
        guardian_id: TEST_GUARDIAN_ID,
        hub_staff_member_id: '99999999-9999-4999-8999-999999999999',
        status: 'checked_in',
        appointment_kind: 'standard',
        title: 'Consulta 21:09',
        notes: 'Nova consulta',
        starts_at: '2026-12-18T21:09:00.000Z',
        care_location_kind: 'own_unit',
        deleted_at: null,
      },
    ],
    hub_clinical_cases: [
      {
        id: CASE_ID,
        clinic_id: TEST_CLINIC_ID,
        pet_id: TEST_PET_ID,
        status: 'active',
        title: 'Tosse',
        deleted_at: null,
      },
    ],
    hub_hospitalizations: [],
    hub_surgeries: [],
    hub_vaccination_records: [],
    hub_deworming_records: [],
    hub_staff_members: [],
    ...extra,
  };
}

describe('presença clínica aberta — 409 enriquecido', () => {
  it('GET /encounters/open-presence devolve destino e flags', async () => {
    configureSupabaseMock({ tables: baseTables() });

    const res = await request(app).get('/api/hub/encounters/open-presence').query({
      clinic_id: TEST_CLINIC_ID,
      pet_id: TEST_PET_ID,
    });

    expect(res.status).toBe(200);
    expect(res.body.presence).toMatchObject({
      kind: 'encounter',
      id: OPEN_ENCOUNTER_ID,
      status: 'in_progress',
      hub_appointment_id: OPEN_APPOINTMENT_ID,
      title: 'Tosse',
      can_complete: true,
      can_cancel: true,
    });
  });

  it('POST /encounters devolve 409 enriquecido quando o pet já tem atendimento aberto', async () => {
    configureSupabaseMock({ tables: baseTables() });

    const res = await request(app).post('/api/hub/encounters').send({
      clinic_id: TEST_CLINIC_ID,
      unit_id: TEST_UNIT_ID,
      pet_id: TEST_PET_ID,
      guardian_id: TEST_GUARDIAN_ID,
      create_new_case: true,
      new_case_title: 'Novo caso',
    });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'PET_OPEN_CLINICAL_PRESENCE',
      open_kind: 'encounter',
      open_id: OPEN_ENCOUNTER_ID,
      open_status: 'in_progress',
      can_complete: true,
      can_cancel: true,
    });
  });

  it('POST /encounters/open-from-appointment devolve 409 enriquecido', async () => {
    configureSupabaseMock({ tables: baseTables() });

    const res = await request(app).post('/api/hub/encounters/open-from-appointment').send({
      clinic_id: TEST_CLINIC_ID,
      hub_appointment_id: SLOT_APPOINTMENT_ID,
      create_new_case: true,
      new_case_title: 'Consulta 21:09',
    });

    expect(res.status).toBe(409);
    expect(res.body.open_kind).toBe('encounter');
    expect(res.body.open_id).toBe(OPEN_ENCOUNTER_ID);
    expect(res.body.hub_appointment_id).toBe(OPEN_APPOINTMENT_ID);
  });

  it('mapeia unique de open-from-appointment para 409 enriquecido', async () => {
    configureSupabaseMock({ tables: baseTables() });
    const client = getMockSupabaseClient() as unknown as {
      from: (table: string) => {
        insert: (payload: unknown) => { single: () => Promise<unknown>; select: (...args: unknown[]) => unknown };
      };
    };
    const originalFrom = client.from.bind(client);
    client.from = (table: string) => {
      const builder = originalFrom(table);
      if (table !== 'hub_encounters') return builder;
      const originalInsert = builder.insert.bind(builder);
      builder.insert = (payload: unknown) => {
        const inserted = originalInsert(payload);
        inserted.single = async () => ({
          data: null,
          error: {
            code: '23505',
            message: 'duplicate key value violates unique constraint "uniq_hub_encounters_pet_open"',
          },
        });
        return inserted;
      };
      return builder;
    };

    const res = await request(app).post('/api/hub/encounters/open-from-appointment').send({
      clinic_id: TEST_CLINIC_ID,
      hub_appointment_id: SLOT_APPOINTMENT_ID,
      allow_duplicate_open: true,
      create_new_case: true,
      new_case_title: 'Consulta 21:09',
    });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'PET_OPEN_CLINICAL_PRESENCE',
      open_kind: 'encounter',
      open_id: OPEN_ENCOUNTER_ID,
    });
  });

  it('bloqueia cancelamento com internação ativa', async () => {
    configureSupabaseMock({
      tables: baseTables({
        hub_hospitalizations: [
          {
            id: HOSP_ID,
            clinic_id: TEST_CLINIC_ID,
            pet_id: TEST_PET_ID,
            hub_encounter_id: OPEN_ENCOUNTER_ID,
            status: 'active',
            deleted_at: null,
          },
        ],
      }),
    });

    const presence = await request(app).get('/api/hub/encounters/open-presence').query({
      clinic_id: TEST_CLINIC_ID,
      pet_id: TEST_PET_ID,
    });
    expect(presence.body.presence.linked_hospitalization_id).toBe(HOSP_ID);
    expect(presence.body.presence.can_cancel).toBe(false);
    expect(presence.body.presence.can_complete).toBe(false);

    const res = await request(app).patch(`/api/hub/encounters/${OPEN_ENCOUNTER_ID}`).send({
      clinic_id: TEST_CLINIC_ID,
      status: 'cancelled',
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ENCOUNTER_CANCEL_BLOCKED');
  });

  it('marca can_complete falso sem conteúdo clínico', async () => {
    configureSupabaseMock({
      tables: baseTables({
        hub_encounters: [
          {
            id: OPEN_ENCOUNTER_ID,
            clinic_id: TEST_CLINIC_ID,
            unit_id: TEST_UNIT_ID,
            pet_id: TEST_PET_ID,
            guardian_id: TEST_GUARDIAN_ID,
            hub_appointment_id: OPEN_APPOINTMENT_ID,
            hub_case_id: CASE_ID,
            status: 'in_progress',
            chief_complaint: null,
            summary_notes: null,
            anamnesis: {},
            physical_exam: {},
            diagnosis: {},
            started_at: '2026-12-18T10:00:00.000Z',
            deleted_at: null,
          },
        ],
      }),
    });

    const res = await request(app).get('/api/hub/encounters/open-presence').query({
      clinic_id: TEST_CLINIC_ID,
      pet_id: TEST_PET_ID,
    });
    expect(res.status).toBe(200);
    expect(res.body.presence.can_complete).toBe(false);
    expect(res.body.presence.complete_block_reason).toMatch(/queixa principal ou o SOAP/i);
  });
});
