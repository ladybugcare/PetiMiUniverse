import {
  appointmentOriginIdsBlockedByInvoicedUnlinkedClinical,
  appointmentServicesShareExecutionShape,
  findAmbiguousUnlinkedGroups,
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

describe('findAmbiguousUnlinkedGroups', () => {
  it('sinaliza 2 agendas + 1 clínica sem vínculo e não trata 1:1 como ambíguo', () => {
    const ambiguous = findAmbiguousUnlinkedGroups({
      clinicalPetId: 'pet-1',
      items: [
        { origin_type: 'appointment_service', origin_id: 'appt-1', hub_service_type_id: 'svc-curativo', pet_id: 'pet-1' },
        { origin_type: 'appointment_service', origin_id: 'appt-2', hub_service_type_id: 'svc-curativo', pet_id: 'pet-1' },
      ],
      clinicalLines: [{ id: 'enc-1', hub_service_type_id: 'svc-curativo', hub_appointment_service_id: null }],
    });
    expect(ambiguous).toHaveLength(1);
    const oneToOne = findAmbiguousUnlinkedGroups({
      clinicalPetId: 'pet-1',
      items: [
        { origin_type: 'appointment_service', origin_id: 'appt-1', hub_service_type_id: 'svc-consulta', pet_id: 'pet-1' },
      ],
      clinicalLines: [{ id: 'enc-1', hub_service_type_id: 'svc-consulta', hub_appointment_service_id: null }],
    });
    expect(oneToOne).toHaveLength(0);
  });
});

describe('appointmentOriginIdsBlockedByInvoicedUnlinkedClinical', () => {
  it('bloqueia espelho da agenda quando a linha clínica faturada está sem vínculo', () => {
    const blocked = appointmentOriginIdsBlockedByInvoicedUnlinkedClinical({
      clinicalPetId: 'pet-1',
      desiredAppointmentLines: [
        { origin_type: 'appointment_service', origin_id: 'appt-1', hub_service_type_id: 'svc-curativo', pet_id: 'pet-1' },
      ],
      invoicedItems: [
        {
          origin_type: 'encounter_service',
          origin_id: 'enc-1',
          hub_service_type_id: 'svc-curativo',
          pet_id: 'pet-1',
        },
      ],
      clinicalLines: [{ id: 'enc-1', hub_service_type_id: 'svc-curativo', hub_appointment_service_id: null }],
    });
    expect([...blocked]).toEqual(['appt-1']);
  });

  it('não bloqueia quando a linha clínica faturada adotou a agenda', () => {
    const blocked = appointmentOriginIdsBlockedByInvoicedUnlinkedClinical({
      clinicalPetId: 'pet-1',
      desiredAppointmentLines: [
        { origin_type: 'appointment_service', origin_id: 'appt-2', hub_service_type_id: 'svc-curativo', pet_id: 'pet-1' },
      ],
      invoicedItems: [
        {
          origin_type: 'encounter_service',
          origin_id: 'enc-1',
          hub_service_type_id: 'svc-curativo',
          pet_id: 'pet-1',
        },
      ],
      clinicalLines: [{ id: 'enc-1', hub_service_type_id: 'svc-curativo', hub_appointment_service_id: 'appt-1' }],
    });
    expect(blocked.size).toBe(0);
  });
});

describe('appointmentServicesShareExecutionShape', () => {
  it('reconhece a mesma execução quando quantidade e tipo por ordem permanecem', () => {
    expect(
      appointmentServicesShareExecutionShape(
        [
          { order_index: 0, hub_service_type_id: 'svc-a' },
          { order_index: 1, hub_service_type_id: 'svc-a' },
        ],
        [
          { order_index: 1, hub_service_type_id: 'svc-a' },
          { order_index: 0, hub_service_type_id: 'svc-a' },
        ],
      ),
    ).toBe(true);
  });

  it('não preserva forma quando um serviço é incluído', () => {
    expect(
      appointmentServicesShareExecutionShape(
        [{ order_index: 0, hub_service_type_id: 'svc-a' }],
        [
          { order_index: 0, hub_service_type_id: 'svc-a' },
          { order_index: 1, hub_service_type_id: 'svc-b' },
        ],
      ),
    ).toBe(false);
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
