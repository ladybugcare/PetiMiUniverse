import {
  isAppointmentServiceUniqueViolation,
  resolveAdoptedAppointmentServiceIds,
  shouldRetryAppointmentAdoption,
} from '../hubOperationalServiceIdentity';

describe('resolveAdoptedAppointmentServiceIds', () => {
  it('adota só o id explícito e preserva a segunda linha do mesmo tipo', () => {
    const adopted = resolveAdoptedAppointmentServiceIds({
      clinicalPetId: 'pet-1',
      items: [
        {
          origin_type: 'appointment_service',
          origin_id: 'appt-1',
          hub_service_type_id: 'svc-curativo',
          pet_id: 'pet-1',
        },
        {
          origin_type: 'appointment_service',
          origin_id: 'appt-2',
          hub_service_type_id: 'svc-curativo',
          pet_id: 'pet-1',
        },
      ],
      clinicalLines: [
        { id: 'enc-1', hub_service_type_id: 'svc-curativo', hub_appointment_service_id: 'appt-1' },
      ],
    });
    expect([...adopted]).toEqual(['appt-1']);
  });

  it('não associa automaticamente quando o pareamento histórico é ambíguo', () => {
    const adopted = resolveAdoptedAppointmentServiceIds({
      clinicalPetId: 'pet-1',
      items: [
        {
          origin_type: 'appointment_service',
          origin_id: 'appt-1',
          hub_service_type_id: 'svc-curativo',
          pet_id: 'pet-1',
        },
        {
          origin_type: 'appointment_service',
          origin_id: 'appt-2',
          hub_service_type_id: 'svc-curativo',
          pet_id: 'pet-1',
        },
      ],
      clinicalLines: [
        { id: 'enc-1', hub_service_type_id: 'svc-curativo', hub_appointment_service_id: null },
      ],
    });
    expect(adopted.size).toBe(0);
  });

  it('pareia 1:1 histórico sem vínculo para não duplicar cobrança', () => {
    const adopted = resolveAdoptedAppointmentServiceIds({
      clinicalPetId: 'pet-1',
      items: [
        {
          origin_type: 'appointment_service',
          origin_id: 'appt-1',
          hub_service_type_id: 'svc-consulta',
          pet_id: 'pet-1',
        },
      ],
      clinicalLines: [
        { id: 'enc-1', hub_service_type_id: 'svc-consulta', hub_appointment_service_id: null },
      ],
    });
    expect([...adopted]).toEqual(['appt-1']);
  });

  it('não pareia linhas de pets diferentes', () => {
    const adopted = resolveAdoptedAppointmentServiceIds({
      clinicalPetId: 'pet-1',
      items: [
        {
          origin_type: 'appointment_service',
          origin_id: 'appt-pet-2',
          hub_service_type_id: 'svc-curativo',
          pet_id: 'pet-2',
        },
      ],
      clinicalLines: [
        { id: 'enc-pet-1', hub_service_type_id: 'svc-curativo', hub_appointment_service_id: null },
      ],
    });
    expect(adopted.size).toBe(0);
  });
});

describe('isAppointmentServiceUniqueViolation', () => {
  it('reconhece o unique de adoção da agenda', () => {
    expect(
      isAppointmentServiceUniqueViolation({
        code: '23505',
        message: 'uniq_hub_encounter_services_appt_svc',
      }),
    ).toBe(true);
    expect(isAppointmentServiceUniqueViolation({ code: '23503', message: 'fk' })).toBe(false);
  });

  it('só retenta adoção quando houve tentativa de vínculo', () => {
    expect(shouldRetryAppointmentAdoption({ code: '23505' }, 'appt-1')).toBe(true);
    expect(shouldRetryAppointmentAdoption({ code: '23505' }, null)).toBe(false);
  });
});
