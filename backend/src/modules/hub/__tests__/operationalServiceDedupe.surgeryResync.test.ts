/**
 * Fase 1A.3 — re-sync de ficha cirúrgica já existente.
 * O contrato atual atualiza só o cabeçalho enquanto a ficha ainda pertence à agenda.
 */
jest.mock('../../../config/supabase', () => require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule());

import { configureSupabaseMock, getMockSupabaseClient } from '../../../__tests__/helpers/supabaseTestDouble';
import { TEST_CLINIC_ID, TEST_GUARDIAN_ID, TEST_PET_ID, TEST_UNIT_ID } from '../../../__tests__/helpers/mockAuth';
import { syncSurgeryForAppointment } from '../hubSurgeryFromAppointment';

const CIRURGIA_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa00c3';
const CIRURGIA_B_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa00c4';
const APPOINTMENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc00c1';
const APPT_LINE_1 = 'dddddddd-dddd-4ddd-8ddd-dddddddd00c2';
const APPT_LINE_2 = 'dddddddd-dddd-4ddd-8ddd-dddddddd00c3';
const APPT_LINE_3 = 'dddddddd-dddd-4ddd-8ddd-dddddddd00c4';

function surgeryServices() {
  return (getMockSupabaseClient()._state.tables.hub_surgery_services ?? []) as Array<Record<string, unknown>>;
}

function surgeries() {
  return (getMockSupabaseClient()._state.tables.hub_surgeries ?? []) as Array<Record<string, unknown>>;
}

function baseTables() {
  return {
    hub_service_types: [
      {
        id: CIRURGIA_ID,
        clinic_id: TEST_CLINIC_ID,
        service_group: 'cirurgia',
        name: 'Curativo cirúrgico',
        active: true,
        price_mode: 'fixed',
        sale_amount: 50,
        cost_amount: 0,
        pricing_matrix: null,
        deleted_at: null,
      },
      {
        id: CIRURGIA_B_ID,
        clinic_id: TEST_CLINIC_ID,
        service_group: 'cirurgia',
        name: 'Anestesia',
        active: true,
        price_mode: 'fixed',
        sale_amount: 80,
        cost_amount: 0,
        pricing_matrix: null,
        deleted_at: null,
      },
    ],
    units: [{ id: TEST_UNIT_ID, clinic_id: TEST_CLINIC_ID, name: 'Matriz', is_main: true }],
    hub_pets: [{ id: TEST_PET_ID, clinic_id: TEST_CLINIC_ID, size_tier: 'medio', deleted_at: null }],
    hub_guardians: [{ id: TEST_GUARDIAN_ID, clinic_id: TEST_CLINIC_ID, deleted_at: null }],
    hub_appointments: [
      {
        id: APPOINTMENT_ID,
        clinic_id: TEST_CLINIC_ID,
        unit_id: TEST_UNIT_ID,
        pet_id: TEST_PET_ID,
        guardian_id: TEST_GUARDIAN_ID,
        hub_staff_member_id: null,
        starts_at: '2026-12-23T14:00:00.000Z',
        status: 'confirmed',
        title: 'Cirurgias',
        intake_hub_case_id: null,
        deleted_at: null,
      },
    ],
    hub_appointment_services: [
      {
        id: APPT_LINE_1,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CIRURGIA_ID,
        sale_amount_applied: 50,
        order_index: 0,
      },
      {
        id: APPT_LINE_2,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CIRURGIA_ID,
        sale_amount_applied: 50,
        order_index: 1,
      },
    ],
    hub_surgeries: [],
    hub_surgery_services: [],
    hub_clinical_timeline_events: [],
  };
}

describe('1A.3 ficha cirúrgica existente', () => {
  beforeEach(() => {
    configureSupabaseMock({ tables: baseTables() });
  });

  it('criação inicial com duas linhas do mesmo tipo e repetição do espelhamento', async () => {
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    expect(surgeryServices()).toHaveLength(2);
    const ids = surgeryServices().map((r) => r.id);
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    expect(surgeryServices()).toHaveLength(2);
    expect(surgeryServices().map((r) => r.id).sort()).toEqual(ids.sort());
  });

  it('inclusão posterior na agenda não reespelha linha nova na ficha existente', async () => {
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    const tables = getMockSupabaseClient()._state.tables;
    tables.hub_appointment_services = [
      ...(tables.hub_appointment_services ?? []),
      {
        id: APPT_LINE_3,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CIRURGIA_B_ID,
        sale_amount_applied: 80,
        order_index: 2,
      },
    ];
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    expect(surgeryServices()).toHaveLength(2);
    expect(surgeryServices().some((r) => r.hub_service_type_id === CIRURGIA_B_ID)).toBe(false);
  });

  it('remoção posterior na agenda não apaga linha já gravada na ficha', async () => {
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    const tables = getMockSupabaseClient()._state.tables;
    tables.hub_appointment_services = [
      {
        id: APPT_LINE_1,
        appointment_id: APPOINTMENT_ID,
        hub_service_type_id: CIRURGIA_ID,
        sale_amount_applied: 50,
        order_index: 0,
      },
    ];
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    expect(surgeryServices()).toHaveLength(2);
  });

  it('alteração de preço/quantidade da agenda não sobrescreve a linha clínica já registrada', async () => {
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    const first = surgeryServices()[0]!;
    first.quantity = 3;
    first.unit_amount = 45;
    first.notes = 'ajuste clínico';
    const tables = getMockSupabaseClient()._state.tables;
    tables.hub_appointment_services = (tables.hub_appointment_services ?? []).map((row) => ({
      ...row,
      sale_amount_applied: 99,
    }));
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    expect(surgeryServices()[0]).toMatchObject({ quantity: 3, unit_amount: 45, notes: 'ajuste clínico' });
  });

  it('serviço incluído diretamente na ficha permanece após novo espelhamento', async () => {
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    const surgeryId = surgeries()[0]!.id as string;
    const tables = getMockSupabaseClient()._state.tables;
    tables.hub_surgery_services = [
      ...(tables.hub_surgery_services ?? []),
      {
        id: 'surg-manual',
        clinic_id: TEST_CLINIC_ID,
        surgery_id: surgeryId,
        hub_service_type_id: CIRURGIA_B_ID,
        hub_appointment_service_id: null,
        service_name: 'Anestesia',
        quantity: 1,
        unit_amount: 80,
        billing_mode: 'charge',
        price_status: 'confirmed',
        deleted_at: null,
      },
    ];
    await syncSurgeryForAppointment({ clinicId: TEST_CLINIC_ID, appointmentId: APPOINTMENT_ID });
    expect(surgeryServices().some((r) => r.id === 'surg-manual')).toBe(true);
    expect(surgeryServices()).toHaveLength(3);
  });
});
