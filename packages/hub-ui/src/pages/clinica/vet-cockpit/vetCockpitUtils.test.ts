import { describe, expect, it } from 'vitest';
import {
  clinicCursorFromYmd,
  computeTurnSummary,
  dayBoardItemFromHubAppointment,
  dayBoardPrimaryActionLabel,
  filterCockpitQueue,
  formatCockpitDayLabel,
  formatCockpitShortDate,
  groupCockpitQueue,
  isDayBoardHospitalization,
  isDayBoardSurgery,
  isFinalOperationalStatus,
  isSurgeryPendingDestination,
  itemOperationalStatus,
  matchesCockpitSearch,
  resolveDayBoardPrimaryAction,
} from './vetCockpitUtils';
import type { HubAppointment } from '../../../api/hubAgendaApi';

describe('formatCockpitDayLabel', () => {
  const now = new Date(2026, 8, 3);

  it('usa singular e Hoje no dia corrente', () => {
    expect(formatCockpitDayLabel(new Date(2026, 8, 3), 1, now)).toBe('Hoje · 1 atendimento');
  });

  it('usa plural no dia corrente', () => {
    expect(formatCockpitDayLabel(new Date(2026, 8, 3), 3, now)).toBe('Hoje · 3 atendimentos');
  });

  it('mostra a data quando o cursor não é hoje', () => {
    const label = formatCockpitDayLabel(new Date(2026, 8, 2), 2, now);
    expect(label).toMatch(/2 atendimentos$/);
    expect(label).not.toMatch(/^Hoje/);
  });
});

describe('isFinalOperationalStatus', () => {
  it('marca finalizado, concluído e cancelado como encerrados', () => {
    expect(isFinalOperationalStatus('completed')).toBe(true);
    expect(isFinalOperationalStatus('done')).toBe(true);
    expect(isFinalOperationalStatus('cancelled')).toBe(true);
  });

  it('mantém status em andamento abertos', () => {
    expect(isFinalOperationalStatus('in_progress')).toBe(false);
    expect(isFinalOperationalStatus('awaiting_exams')).toBe(false);
    expect(isFinalOperationalStatus('waiting')).toBe(false);
  });
});

describe('isDayBoardSurgery', () => {
  it('reconhece item com ficha cirúrgica', () => {
    expect(isDayBoardSurgery({ kind: 'appointment_slot', surgery_id: 's1' })).toBe(true);
  });

  it('reconhece slot do grupo cirurgia', () => {
    expect(
      isDayBoardSurgery({
        kind: 'appointment_slot',
        service_type: { id: 't1', name: 'Castração', service_group: 'cirurgia' },
      }),
    ).toBe(true);
  });

  it('não marca consulta comum', () => {
    expect(
      isDayBoardSurgery({
        kind: 'encounter',
        service_type: { id: 't2', name: 'Consulta', service_group: 'clinica' },
      }),
    ).toBe(false);
  });
});

describe('isDayBoardHospitalization', () => {
  it('reconhece slot do grupo internação', () => {
    expect(
      isDayBoardHospitalization({
        kind: 'appointment_slot',
        service_type: { id: 't1', name: 'Internação — diária', service_group: 'internacao' },
      }),
    ).toBe(true);
  });

  it('não marca consulta ou cirurgia', () => {
    expect(
      isDayBoardHospitalization({
        kind: 'appointment_slot',
        service_type: { id: 't2', name: 'Consulta', service_group: 'clinica' },
      }),
    ).toBe(false);
    expect(
      isDayBoardHospitalization({
        kind: 'appointment_slot',
        surgery_id: 's1',
        service_type: { id: 't3', name: 'Castração', service_group: 'cirurgia' },
      }),
    ).toBe(false);
  });
});

describe('resolveDayBoardPrimaryAction', () => {
  it('prioriza ficha de cirurgia quando há surgery_id', () => {
    expect(
      resolveDayBoardPrimaryAction({
        kind: 'appointment_slot',
        appointment_id: 'a1',
        surgery_id: 's1',
        service_type: { id: 't1', name: 'Castração', service_group: 'cirurgia' },
      }),
    ).toEqual({ kind: 'open_surgery', surgeryId: 's1' });
  });

  it('abre modal de cirurgia quando só há slot do grupo', () => {
    expect(
      resolveDayBoardPrimaryAction({
        kind: 'appointment_slot',
        appointment_id: 'a1',
        service_type: { id: 't1', name: 'Castração', service_group: 'cirurgia' },
      }),
    ).toEqual({ kind: 'start_surgery_from_appointment' });
  });

  it('internação sem encounter pede admissão', () => {
    const action = resolveDayBoardPrimaryAction({
      kind: 'appointment_slot',
      appointment_id: 'a1',
      service_type: { id: 't1', name: 'Internação — diária', service_group: 'internacao' },
    });
    expect(action).toEqual({ kind: 'admit_hospitalization' });
    expect(dayBoardPrimaryActionLabel(action)).toBe('Internar');
  });

  it('consulta usa iniciar consulta', () => {
    const action = resolveDayBoardPrimaryAction({
      kind: 'appointment_slot',
      appointment_id: 'a1',
      service_type: { id: 't1', name: 'Consulta', service_group: 'clinica' },
    });
    expect(action).toEqual({ kind: 'start_consultation' });
    expect(dayBoardPrimaryActionLabel(action)).toBe('Iniciar consulta');
  });
});

describe('formatCockpitShortDate', () => {
  it('formata ISO em pt-BR', () => {
    expect(formatCockpitShortDate('2026-09-03T12:00:00.000Z')).toMatch(/\d{2}\/\d{2}/);
  });

  it('devolve traço sem data', () => {
    expect(formatCockpitShortDate(null)).toBe('—');
  });
});

describe('isSurgeryPendingDestination', () => {
  it('detecta cirurgia concluída sem alta', () => {
    expect(
      isSurgeryPendingDestination({
        kind: 'encounter',
        surgery_id: 's1',
        surgery_status: 'completed',
        surgery_discharge_at: null,
        status: 'in_progress',
      }),
    ).toBe(true);
  });

  it('não marca com alta, em andamento ou sem ficha', () => {
    expect(
      isSurgeryPendingDestination({
        kind: 'encounter',
        surgery_id: 's1',
        surgery_status: 'completed',
        surgery_discharge_at: '2026-11-27T18:00:00.000Z',
      }),
    ).toBe(false);
    expect(
      isSurgeryPendingDestination({
        kind: 'encounter',
        surgery_id: 's1',
        surgery_status: 'in_progress',
      }),
    ).toBe(false);
    expect(isSurgeryPendingDestination({ kind: 'appointment_slot' })).toBe(false);
  });

  it('não marca limbo quando já há internação ativa', () => {
    expect(
      isSurgeryPendingDestination(
        {
          kind: 'encounter',
          surgery_id: 's1',
          surgery_status: 'completed',
          surgery_discharge_at: null,
        },
        { hasActiveHospitalization: true },
      ),
    ).toBe(false);
  });
});

describe('itemOperationalStatus com cirurgia concluída', () => {
  it('preferência completed quando surgery_status é completed', () => {
    expect(
      itemOperationalStatus({
        kind: 'encounter',
        status: 'in_progress',
        surgery_id: 's1',
        surgery_status: 'completed',
      }),
    ).toBe('completed');
  });
});

describe('itemOperationalStatus sem prontuário', () => {
  it('não marca Em atendimento quando a agenda está in_progress sem encounter', () => {
    expect(
      itemOperationalStatus({
        kind: 'appointment_slot',
        appointment_id: 'a1',
        appointment_status: 'in_progress',
      }),
    ).toBe('checked_in');
  });

  it('mantém Em atendimento quando o encounter já existe', () => {
    expect(
      itemOperationalStatus({
        kind: 'encounter',
        encounter_id: 'e1',
        status: 'in_progress',
      }),
    ).toBe('in_progress');
  });
});

describe('fila da operação do dia', () => {
  const waiting = {
    kind: 'appointment_slot' as const,
    appointment_id: 'a-wait',
    appointment_status: 'checked_in',
    pet: { id: 'p1', name: 'Maya' },
    guardian: { id: 'g1', full_name: 'Tiago Ferreira' },
    service_type: { id: 't1', name: 'Consulta' },
    starts_at: '2099-01-01T12:00:00.000Z',
  };
  const inCare = {
    kind: 'encounter' as const,
    encounter_id: 'e1',
    status: 'in_progress' as const,
    pet: { id: 'p2', name: 'Bidu' },
    guardian: { id: 'g2', full_name: 'Rafael Gomes' },
    service_type: { id: 't1', name: 'Consulta clínica' },
    starts_at: '2020-01-01T12:00:00.000Z',
  };
  const done = {
    kind: 'encounter' as const,
    encounter_id: 'e2',
    status: 'completed' as const,
    pet: { id: 'p3', name: 'Thor' },
    starts_at: '2020-01-01T10:00:00.000Z',
  };

  it('resume restantes, atendimento, atraso e encerrados', () => {
    const summary = computeTurnSummary([waiting, inCare, done]);
    expect(summary.remaining).toBe(2);
    expect(summary.inCare).toBe(1);
    expect(summary.done).toBe(1);
    expect(summary.late).toBe(1);
    expect(summary.total).toBe(3);
  });

  it('filtra por indicador e busca pet ou tutor', () => {
    const items = [waiting, inCare, done];
    expect(filterCockpitQueue(items, 'atendimento', '').map((i) => i.pet?.name)).toEqual(['Bidu']);
    expect(filterCockpitQueue(items, 'finalizados', '').map((i) => i.pet?.name)).toEqual(['Thor']);
    expect(matchesCockpitSearch(waiting, 'tiago')).toBe(true);
    expect(filterCockpitQueue(items, 'tudo', 'maya').map((i) => i.pet?.name)).toEqual(['Maya']);
  });

  it('agrupa atendimento, espera e encerrados', () => {
    expect(groupCockpitQueue([waiting, inCare, done]).map((g) => g.id)).toEqual([
      'atendimento',
      'espera',
      'encerrado',
    ]);
  });
});

describe('clinicCursorFromYmd', () => {
  it('monta o cursor local do dia pedido', () => {
    const cursor = clinicCursorFromYmd('2026-11-18');
    expect(cursor).not.toBeNull();
    expect(cursor?.getFullYear()).toBe(2026);
    expect(cursor?.getMonth()).toBe(10);
    expect(cursor?.getDate()).toBe(18);
  });

  it('rejeita data inválida', () => {
    expect(clinicCursorFromYmd('18/11/2026')).toBeNull();
    expect(clinicCursorFromYmd('2026-13-01')).toBeNull();
  });
});

describe('dayBoardItemFromHubAppointment', () => {
  it('vira slot da fila quando ainda não há atendimento', () => {
    const item = dayBoardItemFromHubAppointment({
      id: 'appt-maya',
      clinic_id: 'c1',
      unit_id: null,
      hub_service_type_id: 'svc-1',
      hub_staff_member_id: 'staff-1',
      pet_id: 'pet-maya',
      guardian_id: 'g1',
      starts_at: '2026-11-18T19:00:00.000Z',
      ends_at: '2026-11-18T20:00:00.000Z',
      status: 'checked_in',
      resource_label: null,
      notes: null,
      appointment_kind: 'standard',
      title: 'Internação — diária · Maya',
      description: null,
      series_id: null,
      series_occurrence_date: null,
      created_at: '2026-11-18T12:00:00.000Z',
      updated_at: '2026-11-18T12:00:00.000Z',
      service_type: {
        name: 'Internação — diária',
        code: 'INT',
        service_group: 'internacao',
        agenda_color: null,
        default_duration_minutes: 60,
      },
      staff_member: { full_name: 'Diana Paixão', agenda_color: null },
      pet: { name: 'Maya' },
      guardian: { full_name: 'Tiago Ferreira' },
      unit: null,
      services: [],
      hub_encounter_id: null,
    } as HubAppointment);
    expect(item.kind).toBe('appointment_slot');
    expect(item.appointment_id).toBe('appt-maya');
    expect(item.pet?.name).toBe('Maya');
    expect(item.encounter_id).toBeUndefined();
  });
});
