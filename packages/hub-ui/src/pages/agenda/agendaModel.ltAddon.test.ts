import { describe, expect, it } from 'vitest';
import {
  appointmentHasLevaTrazAddon,
  appointmentMatchesServiceGroup,
  appointmentMatchesServiceType,
  computeDisplayServiceLabel,
  enrichAgendaCardsForGrid,
  type AgendaAppointment,
} from './agendaModel';

function baseAppt(
  overrides: Partial<AgendaAppointment> &
    Pick<AgendaAppointment, 'services' | 'group' | 'hub_service_type_id'> = {
    services: [],
    group: 'banho_tosa',
    hub_service_type_id: 'svc-banho',
  },
): AgendaAppointment {
  const start = new Date('2026-06-15T10:00:00');
  const end = new Date('2026-06-15T11:00:00');
  return {
    id: 'appt-1',
    serviceName: 'Banho',
    group: 'banho_tosa',
    agendaColor: null,
    professionalId: null,
    professionalName: '—',
    resourceLabel: '—',
    unitName: '—',
    petName: 'Rex',
    guardianName: 'Ana',
    start,
    end,
    status: 'confirmed',
    conflict: false,
    hub_service_type_id: 'svc-banho',
    services: [],
    ...overrides,
  };
}

describe('L&T addon na agenda', () => {
  it('detecta addon Leva e Traz', () => {
    const appt = baseAppt({
      services: [
        {
          id: 'l1',
          hub_service_type_id: 'svc-banho',
          name: 'Banho',
          durationMin: 60,
          isAddon: false,
          serviceGroup: 'banho_tosa',
        },
        {
          id: 'l2',
          hub_service_type_id: 'svc-lt',
          name: 'Leva e Traz',
          durationMin: 15,
          isAddon: true,
          serviceGroup: 'leva_traz',
        },
      ],
    });
    expect(appointmentHasLevaTrazAddon(appt)).toBe(true);
  });

  it('não marca addon de outro grupo como L&T', () => {
    const appt = baseAppt({
      services: [
        {
          id: 'l1',
          hub_service_type_id: 'svc-banho',
          name: 'Banho',
          durationMin: 60,
          isAddon: false,
          serviceGroup: 'banho_tosa',
        },
        {
          id: 'l2',
          hub_service_type_id: 'svc-hidra',
          name: 'Hidratação',
          durationMin: 15,
          isAddon: true,
          serviceGroup: 'banho_tosa',
        },
      ],
    });
    expect(appointmentHasLevaTrazAddon(appt)).toBe(false);
  });

  it('rótulo nomeia L&T em vez de só +N adic.', () => {
    const label = computeDisplayServiceLabel({
      title: undefined,
      serviceName: 'Banho',
      petName: 'Rex',
      services: [
        {
          id: 'l1',
          hub_service_type_id: 'svc-banho',
          name: 'Banho',
          durationMin: 60,
          isAddon: false,
          serviceGroup: 'banho_tosa',
        },
        {
          id: 'l2',
          hub_service_type_id: 'svc-lt',
          name: 'Leva e Traz',
          durationMin: 15,
          isAddon: true,
          serviceGroup: 'leva_traz',
        },
      ],
    });
    expect(label).toBe('Banho + Leva e Traz');
  });

  it('título automático mantém o adicional Leva e Traz no rótulo', () => {
    const label = computeDisplayServiceLabel({
      title: 'Banho — Rex',
      serviceName: 'Banho — Rex',
      petName: 'Rex',
      services: [
        {
          id: 'l1',
          hub_service_type_id: 'svc-banho',
          name: 'Banho',
          durationMin: 60,
          isAddon: false,
          serviceGroup: 'banho_tosa',
        },
        {
          id: 'l2',
          hub_service_type_id: 'svc-lt',
          name: 'Leva e Traz',
          durationMin: 15,
          isAddon: true,
          serviceGroup: 'leva_traz',
        },
      ],
    });
    expect(label).toBe('Banho + Leva e Traz');
  });

  it('não repete Leva e Traz quando o título já menciona', () => {
    const label = computeDisplayServiceLabel({
      title: 'Banho + Leva e Traz — Rex',
      serviceName: 'Banho',
      petName: 'Rex',
      services: [
        {
          id: 'l2',
          hub_service_type_id: 'svc-lt',
          name: 'Leva e Traz',
          durationMin: 15,
          isAddon: true,
          serviceGroup: 'leva_traz',
        },
      ],
    });
    expect(label).toBe('Banho + Leva e Traz');
  });

  it('rótulo combina L&T com outros adicionais', () => {
    const label = computeDisplayServiceLabel({
      title: undefined,
      serviceName: 'Banho',
      petName: 'Rex',
      services: [
        {
          id: 'l1',
          hub_service_type_id: 'svc-banho',
          name: 'Banho',
          durationMin: 60,
          isAddon: false,
          serviceGroup: 'banho_tosa',
        },
        {
          id: 'l2',
          hub_service_type_id: 'svc-lt',
          name: 'Leva e Traz',
          durationMin: 15,
          isAddon: true,
          serviceGroup: 'leva_traz',
        },
        {
          id: 'l3',
          hub_service_type_id: 'svc-hidra',
          name: 'Hidratação',
          durationMin: 15,
          isAddon: true,
          serviceGroup: 'banho_tosa',
        },
      ],
    });
    expect(label).toBe('Banho + Leva e Traz +1 adic.');
  });

  it('filtro de grupo inclui addon L&T no banho', () => {
    const appt = baseAppt({
      group: 'banho_tosa',
      serviceGroups: ['banho_tosa', 'leva_traz'],
      services: [
        {
          id: 'l1',
          hub_service_type_id: 'svc-banho',
          name: 'Banho',
          durationMin: 60,
          isAddon: false,
          serviceGroup: 'banho_tosa',
        },
        {
          id: 'l2',
          hub_service_type_id: 'svc-lt',
          name: 'Leva e Traz',
          durationMin: 15,
          isAddon: true,
          serviceGroup: 'leva_traz',
        },
      ],
    });
    expect(appointmentMatchesServiceGroup(appt, 'banho_tosa')).toBe(true);
    expect(appointmentMatchesServiceGroup(appt, 'leva_traz')).toBe(true);
    expect(appointmentMatchesServiceGroup(appt, 'clinica')).toBe(false);
  });

  it('filtro de tipo inclui linha-addon', () => {
    const appt = baseAppt({
      hub_service_type_id: 'svc-banho',
      services: [
        {
          id: 'l1',
          hub_service_type_id: 'svc-banho',
          name: 'Banho',
          durationMin: 60,
          isAddon: false,
          serviceGroup: 'banho_tosa',
        },
        {
          id: 'l2',
          hub_service_type_id: 'svc-lt',
          name: 'Leva e Traz',
          durationMin: 15,
          isAddon: true,
          serviceGroup: 'leva_traz',
        },
      ],
    });
    expect(appointmentMatchesServiceType(appt, 'svc-banho')).toBe(true);
    expect(appointmentMatchesServiceType(appt, 'svc-lt')).toBe(true);
    expect(appointmentMatchesServiceType(appt, 'svc-other')).toBe(false);
  });

  it('enrichAgendaCardsForGrid marca hasLevaTrazAddon', () => {
    const enriched = enrichAgendaCardsForGrid([
      baseAppt({
        services: [
          {
            id: 'l1',
            hub_service_type_id: 'svc-banho',
            name: 'Banho',
            durationMin: 60,
            isAddon: false,
            serviceGroup: 'banho_tosa',
          },
          {
            id: 'l2',
            hub_service_type_id: 'svc-lt',
            name: 'Leva e Traz',
            durationMin: 15,
            isAddon: true,
            serviceGroup: 'leva_traz',
          },
        ],
      }),
    ]);
    expect(enriched).toHaveLength(1);
    expect(enriched[0]!.hasLevaTrazAddon).toBe(true);
    expect(enriched[0]!.displayServiceLabel).toBe('Banho + Leva e Traz');
  });
});
