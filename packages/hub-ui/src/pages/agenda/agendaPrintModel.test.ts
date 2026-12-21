import { describe, expect, it } from 'vitest';
import type { AgendaAppointment } from './agendaModel';
import {
  buildPrintDays,
  groupAppointmentsForPrint,
  printPickupLabel,
  sortAppointmentsByStart,
} from './agendaPrintModel';

function appt(partial: Partial<AgendaAppointment> & { id: string; start: Date }): AgendaAppointment {
  return {
    serviceName: 'Banho',
    group: 'banho_tosa',
    agendaColor: null,
    professionalId: 'p1',
    professionalName: 'Ana',
    resourceLabel: '—',
    unitName: 'Unidade',
    petName: 'Thor',
    guardianName: 'Maria',
    end: new Date(partial.start.getTime() + 60 * 60 * 1000),
    status: 'confirmed',
    ...partial,
  };
}

describe('impressão da agenda', () => {
  it('ordena por horário', () => {
    const late = appt({ id: 'b', start: new Date(2026, 11, 20, 11, 0) });
    const early = appt({ id: 'a', start: new Date(2026, 11, 20, 9, 0) });
    expect(sortAppointmentsByStart([late, early]).map((a) => a.id)).toEqual(['a', 'b']);
  });

  it('monta os sete dias da semana e separa os atendimentos por dia', () => {
    const weekStart = new Date(2026, 11, 14);
    const days = buildPrintDays(
      'week',
      new Date(2026, 11, 16),
      [
        appt({ id: 'seg', start: new Date(2026, 11, 14, 9, 0) }),
        appt({ id: 'qua', start: new Date(2026, 11, 16, 10, 0) }),
      ],
      weekStart,
    );
    expect(days).toHaveLength(7);
    expect(days[0]?.appointments.map((a) => a.id)).toEqual(['seg']);
    expect(days[2]?.appointments.map((a) => a.id)).toEqual(['qua']);
    expect(days[1]?.appointments).toEqual([]);
  });

  it('monta todos os dias do mês', () => {
    const days = buildPrintDays('month', new Date(2026, 11, 20), [], new Date(2026, 11, 14));
    expect(days).toHaveLength(31);
    expect(days[0]?.ymd).toBe('2026-12-01');
    expect(days[30]?.ymd).toBe('2026-12-31');
  });

  it('agrupa por profissional e deixa não atribuído no fim', () => {
    const groups = groupAppointmentsForPrint(
      [
        appt({ id: '1', start: new Date(2026, 11, 20, 9), professionalId: null, professionalName: 'Não atribuído' }),
        appt({ id: '2', start: new Date(2026, 11, 20, 10), professionalId: 'b', professionalName: 'Bruno' }),
        appt({ id: '3', start: new Date(2026, 11, 20, 8), professionalId: 'a', professionalName: 'Ana' }),
        appt({ id: '4', start: new Date(2026, 11, 20, 11), professionalId: 'a', professionalName: 'Ana' }),
      ],
      'professional',
    );
    expect(groups.map((g) => g.label)).toEqual(['Ana', 'Bruno', 'Não atribuído']);
    expect(groups[0]?.appointments.map((a) => a.id)).toEqual(['3', '4']);
  });

  it('agrupa recursos pelo nome do catálogo', () => {
    const groups = groupAppointmentsForPrint(
      [
        appt({
          id: '1',
          start: new Date(2026, 11, 20, 9),
          hubResourceId: 'r1',
          resourceLabel: '—',
        }),
      ],
      'resource',
      new Map([['r1', 'Mesa 1']]),
    );
    expect(groups[0]?.label).toBe('Mesa 1');
  });

  it('descreve leva e traz', () => {
    expect(
      printPickupLabel(
        appt({
          id: '1',
          start: new Date(2026, 11, 20, 9),
          pickupPackage: { hasBefore: true, hasAfter: true },
        }),
      ),
    ).toBe('Busca e Entrega');
    expect(
      printPickupLabel(appt({ id: '2', start: new Date(2026, 11, 20, 9), hasLevaTrazAddon: true })),
    ).toBe('Leva e Traz');
  });
});
