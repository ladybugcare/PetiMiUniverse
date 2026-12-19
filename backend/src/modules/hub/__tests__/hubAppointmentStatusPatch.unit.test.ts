import { describe, expect, it } from 'vitest';
import { isAppointmentStatusOnlyPatch } from '../hubAppointmentStatusPatch';

describe('isAppointmentStatusOnlyPatch', () => {
  it('reconhece PATCH só de status', () => {
    expect(isAppointmentStatusOnlyPatch({ clinic_id: 'c1', status: 'checked_in' })).toBe(true);
    expect(
      isAppointmentStatusOnlyPatch({
        clinic_id: 'c1',
        status: 'done',
        allow_schedule_overlap: true,
      }),
    ).toBe(true);
  });

  it('rejeita PATCH com campos estruturais', () => {
    expect(isAppointmentStatusOnlyPatch({ clinic_id: 'c1' })).toBe(false);
    expect(
      isAppointmentStatusOnlyPatch({
        clinic_id: 'c1',
        status: 'checked_in',
        notes: 'obs',
      }),
    ).toBe(false);
    expect(
      isAppointmentStatusOnlyPatch({
        clinic_id: 'c1',
        status: 'confirmed',
        starts_at: '2026-12-19T12:00:00.000Z',
      }),
    ).toBe(false);
  });
});
