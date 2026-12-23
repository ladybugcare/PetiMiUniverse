/**
 * Caracterização integrada da Fase 1A (mock Supabase).
 * Cobre adoção na criação, espelho cirúrgico e sync da comanda.
 */
jest.mock('../../../config/supabase', () => require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule());
jest.mock('../../../middleware/authMiddleware', () =>
  require('../../../__tests__/helpers/authTestDouble').getAuthMiddlewareModule()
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
import { syncOpenComandasAfterEncounterChargeableChange } from '../hubComandasController';
import { syncSurgeryForAppointment } from '../hubSurgeryFromAppointment';

const CURATIVO_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa00c1';
const CONSULTA_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa00c2';
const CIRURGIA_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa00c3';
const ENCOUNTER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb00c1';
const APPOINTMENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc00c1';
const APPT_CONSULTA_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd00c1';
const APPT_CURATIVO_1 = 'dddddddd-dddd-4ddd-8ddd-dddddddd00c2';
const APPT_CURATIVO_2 = 'dddddddd-dddd-4ddd-8ddd-dddddddd00c3';
const COMANDA_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee00c1';
const PET_2_ID = '55555555-5555-4555-8555-555555555556';

function serviceType(id: string, group: string, name: string, sale: number) {
  return {
    id,
    clinic_id: TEST_CLINIC_ID,
    service_group: group,
    name,
    active: true,
    price_mode: 'fixed',
    sale_amount: sale,
    cost_amount: 0,
    pricing_matrix: null,
    deleted_at: null,
    is_encounter_application: false,
    list_in_encounter_services: true,
  };
}

function baseClinicTables() {
  return {
    hub_service_types: [
      serviceType(CURATIVO_ID, 'clinica', 'Curativo', 50),
      serviceType(CONSULTA_ID, 'clinica', 'Consulta', 180),
      serviceType(CIRURGIA_ID, 'cirurgia', 'Curativo cirúrgico', 50),
    ],
    units: [{ id: TEST_UNIT_ID, clinic_id: TEST_CLINIC_ID, name: 'Matriz', is_main: true }],
    hub_pets: [
      { id: TEST_PET_ID, clinic_id: TEST_CLINIC_ID, size_tier: 'medio', deleted_at: null },
      { id: PET_2_ID, clinic_id: TEST_CLINIC_ID, size_tier: 'medio', deleted_at: null },
    ],
    hub_guardians: [{ id: TEST_GUARDIAN_ID, clinic_id: TEST_CLINIC_ID, deleted_at: null }],
    hub_pet_guardians: [{ id: 'link-1', pet_id: TEST_PET_ID, guardian_id: TEST_GUARDIAN_ID }],
    hub_appointments: [
      {
        id: APPOINTMENT_ID,
        clinic_id: TEST_CLINIC_ID,
        unit_id: TEST_UNIT_ID,
        pet_id: TEST_PET_ID,
        guardian_id: TEST_GUARDIAN_ID,
        hub_service_type_id: CONSULTA_ID,
        status: 'in_progress',
        title: 'Consulta',
        starts_at: '2026-12-23T12:00:00.000Z',
        ends_at: '2026-12-23T12:30:00.000Z',
        deleted_at: null,
      },
    ],
    hub_appointment_services: [
      {
        id: APPT_CONSULTA_ID,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CONSULTA_ID,
        sale_amount_applied: 180,
        order_index: 0,
        hub_service_types: { name: 'Consulta', sale_amount: 180 },
      },
    ],
    hub_encounters: [
      {
        id: ENCOUNTER_ID,
        clinic_id: TEST_CLINIC_ID,
        unit_id: TEST_UNIT_ID,
        guardian_id: TEST_GUARDIAN_ID,
        pet_id: TEST_PET_ID,
        hub_appointment_id: APPOINTMENT_ID,
        hub_case_id: null,
        status: 'in_progress',
        billing_waived_at: null,
        deleted_at: null,
      },
    ],
    hub_encounter_services: [],
    hub_surgeries: [],
    hub_surgery_services: [],
    hub_comandas: [
      {
        id: COMANDA_ID,
        clinic_id: TEST_CLINIC_ID,
        unit_id: TEST_UNIT_ID,
        guardian_id: TEST_GUARDIAN_ID,
        pet_id: TEST_PET_ID,
        origin_type: 'appointment',
        origin_id: APPOINTMENT_ID,
        hub_encounter_id: ENCOUNTER_ID,
        status: 'aberta',
        financial_status: 'open',
        subtotal_amount: 180,
        discount_amount: 0,
        total_amount: 180,
        deleted_at: null,
      },
    ],
    hub_comanda_items: [
      {
        id: 'item-consulta',
        clinic_id: TEST_CLINIC_ID,
        comanda_id: COMANDA_ID,
        pet_id: TEST_PET_ID,
        item_kind: 'service',
        hub_service_type_id: CONSULTA_ID,
        description: 'Consulta',
        quantity: 1,
        unit_amount: 180,
        discount_amount: 0,
        line_total: 180,
        origin_type: 'appointment_service',
        origin_id: APPT_CONSULTA_ID,
        sort_order: 0,
      },
    ],
    hub_receivables: [],
    hub_receivable_lines: [],
    hub_payments: [],
    hub_clinical_exams: [],
    hub_vaccination_records: [],
    hub_prescriptions: [],
    hub_encounter_medication_administrations: [],
    hub_comanda_events: [],
  };
}

function encounterServices() {
  return (getMockSupabaseClient()._state.tables.hub_encounter_services ?? []) as Array<Record<string, unknown>>;
}

function surgeryServices() {
  return (getMockSupabaseClient()._state.tables.hub_surgery_services ?? []) as Array<Record<string, unknown>>;
}

function comandaItems() {
  return ((getMockSupabaseClient()._state.tables.hub_comanda_items ?? []) as Array<Record<string, unknown>>).filter(
    (it) => it.comanda_id === COMANDA_ID,
  );
}

describe('1A caracterização — criação e sync', () => {
  beforeEach(() => {
    configureSupabaseMock({ tables: baseClinicTables() });
  });

  it('A: lançar a consulta do atendimento adota a linha da agenda', async () => {
    const res = await request(app)
      .post(`/api/hub/clinical/encounters/${ENCOUNTER_ID}/services`)
      .send({ clinic_id: TEST_CLINIC_ID, hub_service_type_id: CONSULTA_ID, quantity: 1 });

    expect(res.status).toBe(201);
    expect(encounterServices()).toHaveLength(1);
    expect(encounterServices()[0]?.hub_appointment_service_id).toBe(APPT_CONSULTA_ID);

    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);
    const consultaLines = comandaItems().filter((it) => it.hub_service_type_id === CONSULTA_ID);
    expect(consultaLines).toHaveLength(1);
    expect(Number(consultaLines[0]?.line_total)).toBe(180);
  });

  it('agenda com dois curativos: cada lançamento adota uma linha distinta', async () => {
    const tables = getMockSupabaseClient()._state.tables;
    tables.hub_appointment_services = [
      ...(tables.hub_appointment_services ?? []),
      {
        id: APPT_CURATIVO_1,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CURATIVO_ID,
        sale_amount_applied: 50,
        order_index: 1,
      },
      {
        id: APPT_CURATIVO_2,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CURATIVO_ID,
        sale_amount_applied: 50,
        order_index: 2,
      },
    ];

    const first = await request(app)
      .post(`/api/hub/clinical/encounters/${ENCOUNTER_ID}/services`)
      .send({ clinic_id: TEST_CLINIC_ID, hub_service_type_id: CURATIVO_ID, quantity: 1, unit_amount: 50 });
    const second = await request(app)
      .post(`/api/hub/clinical/encounters/${ENCOUNTER_ID}/services`)
      .send({ clinic_id: TEST_CLINIC_ID, hub_service_type_id: CURATIVO_ID, quantity: 1, unit_amount: 50 });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const rows = encounterServices().filter((r) => r.hub_service_type_id === CURATIVO_ID);
    expect(rows.map((r) => r.hub_appointment_service_id).sort()).toEqual([APPT_CURATIVO_1, APPT_CURATIVO_2].sort());
  });

  it('isolamento: lançar serviço com clinic_id de outra clínica não encontra o atendimento', async () => {
    const res = await request(app)
      .post(`/api/hub/clinical/encounters/${ENCOUNTER_ID}/services`)
      .send({
        clinic_id: '99999999-9999-4999-8999-999999999999',
        hub_service_type_id: CONSULTA_ID,
        quantity: 1,
      });
    expect(res.status).toBe(404);
    expect(encounterServices()).toHaveLength(0);
  });

  it('D: segundo curativo no atendimento não reutiliza a linha já adotada da agenda', async () => {
    const tables = getMockSupabaseClient()._state.tables;
    tables.hub_appointment_services = [
      ...(tables.hub_appointment_services ?? []),
      {
        id: APPT_CURATIVO_1,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CURATIVO_ID,
        sale_amount_applied: 50,
        order_index: 1,
      },
    ];

    const first = await request(app)
      .post(`/api/hub/clinical/encounters/${ENCOUNTER_ID}/services`)
      .send({ clinic_id: TEST_CLINIC_ID, hub_service_type_id: CURATIVO_ID, quantity: 1, unit_amount: 50 });
    const second = await request(app)
      .post(`/api/hub/clinical/encounters/${ENCOUNTER_ID}/services`)
      .send({ clinic_id: TEST_CLINIC_ID, hub_service_type_id: CURATIVO_ID, quantity: 1, unit_amount: 50 });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const rows = encounterServices().filter((r) => r.hub_service_type_id === CURATIVO_ID);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.hub_appointment_service_id).toBe(APPT_CURATIVO_1);
    expect(rows[1]?.hub_appointment_service_id ?? null).toBeNull();
    expect(rows[0]?.id).not.toBe(rows[1]?.id);

    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);
    const curativos = comandaItems().filter((it) => it.hub_service_type_id === CURATIVO_ID);
    expect(curativos).toHaveLength(2);
    expect(curativos.reduce((s, it) => s + Number(it.line_total ?? 0), 0)).toBe(100);
  });

  it('B/C: dois curativos no atendimento sincronizam duas vezes sem terceira cobrança', async () => {
    configureSupabaseMock({
      tables: {
        ...baseClinicTables(),
        hub_encounter_services: [
          {
            id: '11111111-1111-4111-8111-1111111111c1',
            clinic_id: TEST_CLINIC_ID,
            hub_encounter_id: ENCOUNTER_ID,
            hub_service_type_id: CURATIVO_ID,
            hub_appointment_service_id: null,
            service_name: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            billing_mode: 'charge',
            price_status: 'confirmed',
            deleted_at: null,
            sort_order: 0,
          },
          {
            id: '11111111-1111-4111-8111-1111111111c2',
            clinic_id: TEST_CLINIC_ID,
            hub_encounter_id: ENCOUNTER_ID,
            hub_service_type_id: CURATIVO_ID,
            hub_appointment_service_id: null,
            service_name: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            billing_mode: 'charge',
            price_status: 'confirmed',
            deleted_at: null,
            sort_order: 1,
          },
        ],
      },
    });

    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);
    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);

    const curativos = comandaItems().filter((it) => it.origin_type === 'encounter_service');
    expect(curativos.map((it) => it.origin_id).sort()).toEqual([
      '11111111-1111-4111-8111-1111111111c1',
      '11111111-1111-4111-8111-1111111111c2',
    ]);
    expect(curativos).toHaveLength(2);
    expect(curativos.reduce((s, it) => s + Number(it.line_total ?? 0), 0)).toBe(100);
  });

  it('E: espelho cirúrgico preserva duas linhas do mesmo serviço e não duplica ao repetir', async () => {
    const tables = getMockSupabaseClient()._state.tables;
    tables.hub_appointments = [
      {
        id: APPOINTMENT_ID,
        clinic_id: TEST_CLINIC_ID,
        unit_id: TEST_UNIT_ID,
        pet_id: TEST_PET_ID,
        guardian_id: TEST_GUARDIAN_ID,
        hub_staff_member_id: null,
        starts_at: '2026-12-23T14:00:00.000Z',
        status: 'confirmed',
        title: 'Curativos',
        intake_hub_case_id: null,
        deleted_at: null,
      },
    ];
    tables.hub_appointment_services = [
      {
        id: APPT_CURATIVO_1,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CIRURGIA_ID,
        sale_amount_applied: 50,
        order_index: 0,
      },
      {
        id: APPT_CURATIVO_2,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CIRURGIA_ID,
        sale_amount_applied: 50,
        order_index: 1,
      },
    ];
    tables.hub_surgeries = [];
    tables.hub_surgery_services = [];

    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });

    const rows = surgeryServices();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.hub_appointment_service_id).sort()).toEqual([APPT_CURATIVO_1, APPT_CURATIVO_2].sort());
  });

  it('F: alterar quantidade da execução atualiza a comanda sem criar outra linha', async () => {
    configureSupabaseMock({
      tables: {
        ...baseClinicTables(),
        hub_encounter_services: [
          {
            id: '11111111-1111-4111-8111-1111111111c1',
            clinic_id: TEST_CLINIC_ID,
            hub_encounter_id: ENCOUNTER_ID,
            hub_service_type_id: CURATIVO_ID,
            hub_appointment_service_id: null,
            service_name: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            billing_mode: 'charge',
            price_status: 'confirmed',
            deleted_at: null,
            sort_order: 0,
          },
        ],
      },
    });

    const patch = await request(app)
      .patch(`/api/hub/clinical/encounters/${ENCOUNTER_ID}/services/11111111-1111-4111-8111-1111111111c1`)
      .send({ clinic_id: TEST_CLINIC_ID, quantity: 2 });
    expect(patch.status).toBe(200);

    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);
    const curativos = comandaItems().filter((it) => it.origin_type === 'encounter_service');
    expect(curativos).toHaveLength(1);
    expect(Number(curativos[0]?.quantity)).toBe(2);
    expect(Number(curativos[0]?.line_total)).toBe(100);
  });

  it('G: excluir um curativo remove só aquela execução da comanda', async () => {
    configureSupabaseMock({
      tables: {
        ...baseClinicTables(),
        hub_encounter_services: [
          {
            id: '11111111-1111-4111-8111-1111111111c1',
            clinic_id: TEST_CLINIC_ID,
            hub_encounter_id: ENCOUNTER_ID,
            hub_service_type_id: CURATIVO_ID,
            hub_appointment_service_id: null,
            service_name: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            billing_mode: 'charge',
            price_status: 'confirmed',
            deleted_at: null,
            sort_order: 0,
          },
          {
            id: '11111111-1111-4111-8111-1111111111c2',
            clinic_id: TEST_CLINIC_ID,
            hub_encounter_id: ENCOUNTER_ID,
            hub_service_type_id: CURATIVO_ID,
            hub_appointment_service_id: null,
            service_name: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            billing_mode: 'charge',
            price_status: 'confirmed',
            deleted_at: null,
            sort_order: 1,
          },
        ],
      },
    });

    const del = await request(app)
      .delete(`/api/hub/clinical/encounters/${ENCOUNTER_ID}/services/11111111-1111-4111-8111-1111111111c1`)
      .query({ clinic_id: TEST_CLINIC_ID });
    expect(del.status).toBe(204);

    const remaining = encounterServices().filter((r) => !r.deleted_at && r.hub_service_type_id === CURATIVO_ID);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.id).toBe('11111111-1111-4111-8111-1111111111c2');

    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);
    const billed = comandaItems().filter((it) => it.origin_type === 'encounter_service');
    expect(billed).toHaveLength(1);
    expect(billed[0]?.origin_id).toBe('11111111-1111-4111-8111-1111111111c2');
  });

  it('H: linha histórica sem vínculo e duas execuções ambíguas da agenda não são associadas automaticamente', async () => {
    configureSupabaseMock({
      tables: {
        ...baseClinicTables(),
        hub_appointment_services: [
          {
            id: APPT_CURATIVO_1,
            appointment_id: APPOINTMENT_ID,
            hub_service_type_id: CURATIVO_ID,
            sale_amount_applied: 50,
            order_index: 0,
          },
          {
            id: APPT_CURATIVO_2,
            appointment_id: APPOINTMENT_ID,
            hub_service_type_id: CURATIVO_ID,
            sale_amount_applied: 50,
            order_index: 1,
          },
        ],
        hub_comanda_items: [
          {
            id: 'item-cur-1',
            clinic_id: TEST_CLINIC_ID,
            comanda_id: COMANDA_ID,
            pet_id: TEST_PET_ID,
            item_kind: 'service',
            hub_service_type_id: CURATIVO_ID,
            description: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            discount_amount: 0,
            line_total: 50,
            origin_type: 'appointment_service',
            origin_id: APPT_CURATIVO_1,
            sort_order: 0,
          },
          {
            id: 'item-cur-2',
            clinic_id: TEST_CLINIC_ID,
            comanda_id: COMANDA_ID,
            pet_id: TEST_PET_ID,
            item_kind: 'service',
            hub_service_type_id: CURATIVO_ID,
            description: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            discount_amount: 0,
            line_total: 50,
            origin_type: 'appointment_service',
            origin_id: APPT_CURATIVO_2,
            sort_order: 1,
          },
        ],
        hub_encounter_services: [
          {
            id: '11111111-1111-4111-8111-1111111111c9',
            clinic_id: TEST_CLINIC_ID,
            hub_encounter_id: ENCOUNTER_ID,
            hub_service_type_id: CURATIVO_ID,
            hub_appointment_service_id: null,
            service_name: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            billing_mode: 'charge',
            price_status: 'confirmed',
            deleted_at: null,
            sort_order: 0,
          },
        ],
      },
    });

    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);
    const appointmentLines = comandaItems().filter((it) => it.origin_type === 'appointment_service');
    expect(appointmentLines).toHaveLength(2);
    expect(comandaItems().some((it) => it.origin_id === '11111111-1111-4111-8111-1111111111c9')).toBe(false);
    expect(comandaItems().reduce((s, it) => s + Number(it.line_total ?? 0), 0)).toBe(100);
  });

  it('H-faturada: linha clínica histórica já faturada não ganha espelho novo da agenda', async () => {
    configureSupabaseMock({
      tables: {
        ...baseClinicTables(),
        hub_appointment_services: [
          {
            id: APPT_CURATIVO_1,
            appointment_id: APPOINTMENT_ID,
            hub_service_type_id: CURATIVO_ID,
            sale_amount_applied: 50,
            order_index: 0,
          },
          {
            id: APPT_CURATIVO_2,
            appointment_id: APPOINTMENT_ID,
            hub_service_type_id: CURATIVO_ID,
            sale_amount_applied: 50,
            order_index: 1,
          },
        ],
        hub_encounter_services: [
          {
            id: '11111111-1111-4111-8111-1111111111c9',
            clinic_id: TEST_CLINIC_ID,
            hub_encounter_id: ENCOUNTER_ID,
            hub_service_type_id: CURATIVO_ID,
            hub_appointment_service_id: null,
            service_name: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            billing_mode: 'charge',
            price_status: 'confirmed',
            deleted_at: null,
            sort_order: 0,
          },
        ],
        hub_comanda_items: [
          {
            id: 'item-enc-historico',
            clinic_id: TEST_CLINIC_ID,
            comanda_id: COMANDA_ID,
            pet_id: TEST_PET_ID,
            item_kind: 'service',
            hub_service_type_id: CURATIVO_ID,
            description: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            discount_amount: 0,
            line_total: 50,
            origin_type: 'encounter_service',
            origin_id: '11111111-1111-4111-8111-1111111111c9',
            sort_order: 0,
          },
          {
            id: 'item-manual',
            clinic_id: TEST_CLINIC_ID,
            comanda_id: COMANDA_ID,
            pet_id: TEST_PET_ID,
            item_kind: 'service',
            hub_service_type_id: null,
            description: 'Item manual',
            quantity: 1,
            unit_amount: 20,
            discount_amount: 0,
            line_total: 20,
            origin_type: 'manual',
            origin_id: null,
            sort_order: 1,
          },
        ],
        hub_receivables: [
          {
            id: 'rec-historico',
            clinic_id: TEST_CLINIC_ID,
            comanda_id: COMANDA_ID,
            status: 'pending',
            final_amount: 50,
            original_amount: 50,
            deleted_at: null,
          },
        ],
        hub_receivable_lines: [
          {
            id: 'rl-historico',
            clinic_id: TEST_CLINIC_ID,
            receivable_id: 'rec-historico',
            comanda_id: COMANDA_ID,
            comanda_item_id: 'item-enc-historico',
            covers_comanda_item: true,
            line_total: 50,
          },
        ],
      },
    });

    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);
    expect(comandaItems().some((it) => it.id === 'item-enc-historico')).toBe(true);
    expect(comandaItems().some((it) => it.origin_type === 'appointment_service')).toBe(false);
    expect(comandaItems().some((it) => it.origin_type === 'manual')).toBe(true);
    expect(comandaItems().reduce((s, it) => s + Number(it.line_total ?? 0), 0)).toBe(70);
  });

  it('K: duas execuções do mesmo tipo geram origens distintas para comissão e estoque', async () => {
    configureSupabaseMock({
      tables: {
        ...baseClinicTables(),
        hub_encounter_services: [
          {
            id: '11111111-1111-4111-8111-1111111111c1',
            clinic_id: TEST_CLINIC_ID,
            hub_encounter_id: ENCOUNTER_ID,
            hub_service_type_id: CURATIVO_ID,
            hub_appointment_service_id: null,
            service_name: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            billing_mode: 'charge',
            price_status: 'confirmed',
            deleted_at: null,
            sort_order: 0,
          },
          {
            id: '11111111-1111-4111-8111-1111111111c2',
            clinic_id: TEST_CLINIC_ID,
            hub_encounter_id: ENCOUNTER_ID,
            hub_service_type_id: CURATIVO_ID,
            hub_appointment_service_id: null,
            service_name: 'Curativo',
            quantity: 1,
            unit_amount: 50,
            billing_mode: 'charge',
            price_status: 'confirmed',
            deleted_at: null,
            sort_order: 1,
          },
        ],
      },
    });

    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);
    await syncOpenComandasAfterEncounterChargeableChange(TEST_CLINIC_ID, ENCOUNTER_ID);
    const billed = comandaItems().filter((it) => it.origin_type === 'encounter_service');
    expect(new Set(billed.map((it) => it.origin_id)).size).toBe(2);
    expect(billed).toHaveLength(2);
  });
});
