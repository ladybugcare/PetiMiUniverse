import { describe, expect, it } from 'vitest';
import {
  countsAsPriorGroomingSession,
  sessionBelongsToGroomingDayBoard,
} from '../groomingDayBoard';

const FROM = '2026-12-19T03:00:00.000Z';
const TO = '2026-12-20T02:59:59.999Z';
const TODAY_APPTS = new Set(['appt-today']);

describe('sessionBelongsToGroomingDayBoard', () => {
  it('inclui sessão ligada ao agendamento de hoje, mesmo sem check-in no intervalo', () => {
    expect(
      sessionBelongsToGroomingDayBoard(
        { hub_appointment_id: 'appt-today', checked_in_at: '2026-12-18T12:00:00.000Z', created_at: '2026-12-18T12:00:00.000Z' },
        { from: FROM, to: TO, groomingApptIds: TODAY_APPTS },
      ),
    ).toBe(true);
  });

  it('inclui sessão com check-in no dia, mesmo se o agendamento ficou fora do range', () => {
    expect(
      sessionBelongsToGroomingDayBoard(
        { hub_appointment_id: 'appt-other', checked_in_at: '2026-12-19T14:00:00.000Z', created_at: '2026-12-18T10:00:00.000Z' },
        { from: FROM, to: TO, groomingApptIds: TODAY_APPTS },
      ),
    ).toBe(true);
  });

  it('inclui avulso criado hoje sem agendamento', () => {
    expect(
      sessionBelongsToGroomingDayBoard(
        { hub_appointment_id: null, checked_in_at: null, created_at: '2026-12-19T15:00:00.000Z' },
        { from: FROM, to: TO, groomingApptIds: TODAY_APPTS },
      ),
    ).toBe(true);
  });

  it('exclui sessão antiga de outro dia', () => {
    expect(
      sessionBelongsToGroomingDayBoard(
        { hub_appointment_id: 'appt-old', checked_in_at: '2026-11-01T12:00:00.000Z', created_at: '2026-11-01T12:00:00.000Z' },
        { from: FROM, to: TO, groomingApptIds: TODAY_APPTS },
      ),
    ).toBe(false);
  });
});

describe('countsAsPriorGroomingSession', () => {
  const opts = { from: FROM, to: TO, todayApptIds: TODAY_APPTS };

  it('conta sessão pronta de outro dia', () => {
    expect(
      countsAsPriorGroomingSession(
        {
          hub_appointment_id: 'appt-old',
          grooming_stage: 'ready',
          checked_in_at: '2026-12-10T12:00:00.000Z',
          created_at: '2026-12-10T12:00:00.000Z',
        },
        opts,
      ),
    ).toBe(true);
  });

  it('não conta a sessão do próprio dia', () => {
    expect(
      countsAsPriorGroomingSession(
        {
          hub_appointment_id: 'appt-today',
          grooming_stage: 'closed',
          closed_at: '2026-12-19T18:00:00.000Z',
          checked_in_at: '2026-12-19T13:00:00.000Z',
        },
        opts,
      ),
    ).toBe(false);
  });

  it('ignora sessão ainda em atendimento', () => {
    expect(
      countsAsPriorGroomingSession(
        {
          hub_appointment_id: 'appt-old',
          grooming_stage: 'in_service',
          checked_in_at: '2026-12-10T12:00:00.000Z',
        },
        opts,
      ),
    ).toBe(false);
  });
});
