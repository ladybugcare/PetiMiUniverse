import { describe, expect, it } from 'vitest';
import type { GroomingDayBoardItem } from '../../api/hubGroomingApi';
import {
  applyGroomingConfirmToBoardItem,
  applyGroomingSessionToBoardItem,
  patchGroomingBoardItems,
} from './groomingBoardPatch';

function slot(overrides: Partial<GroomingDayBoardItem> = {}): GroomingDayBoardItem {
  return {
    kind: 'appointment_slot',
    appointment_id: 'a1',
    grooming_stage: 'scheduled',
    starts_at: '2026-12-19T12:00:00.000Z',
    ends_at: '2026-12-19T13:00:00.000Z',
    appointment_status: 'confirmed',
    is_late: true,
    ...overrides,
  };
}

describe('applyGroomingSessionToBoardItem', () => {
  it('vira sessão e tira o atraso ao iniciar o atendimento', () => {
    const next = applyGroomingSessionToBoardItem(slot(), {
      id: 's1',
      grooming_stage: 'in_service',
      paused_at: null,
      priority: 0,
    });
    expect(next.kind).toBe('session');
    expect(next.session_id).toBe('s1');
    expect(next.grooming_stage).toBe('in_service');
    expect(next.appointment_status).toBe('in_progress');
    expect(next.is_late).toBe(false);
  });

  it('mantém atraso enquanto o pet ainda espera', () => {
    const next = applyGroomingSessionToBoardItem(slot(), {
      id: 's1',
      grooming_stage: 'queued',
    });
    expect(next.is_late).toBe(true);
    expect(next.appointment_status).toBe('checked_in');
  });
});

describe('applyGroomingConfirmToBoardItem', () => {
  it('marca o agendamento como confirmado', () => {
    const next = applyGroomingConfirmToBoardItem(slot({ appointment_status: 'pending_confirm' }));
    expect(next.appointment_status).toBe('confirmed');
    expect(next.grooming_stage).toBe('scheduled');
  });
});

describe('patchGroomingBoardItems', () => {
  it('altera só o card da chave', () => {
    const items = [slot(), slot({ appointment_id: 'a2', session_id: 's2', kind: 'session' })];
    const next = patchGroomingBoardItems(items, 's2', (item) => ({ ...item, priority: 1 }));
    expect(next[0].priority).toBeUndefined();
    expect(next[1].priority).toBe(1);
  });
});
