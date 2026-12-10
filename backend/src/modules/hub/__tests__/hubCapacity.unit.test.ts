import { describe, expect, it } from 'vitest';

/**
 * Espelha a lógica de parse do hubCapacity (mensagens RPC) sem bater no banco.
 */
function parsePlanLimitError(message: string): { code: string; details: Record<string, unknown> } | null {
  const users = /^PLAN_LIMIT_USERS:(\d+):(\d+):(\d+)/.exec(message);
  if (users) {
    return {
      code: 'PLAN_LIMIT_USERS',
      details: {
        max_users: Number(users[1]),
        consumed_seats: Number(users[2]),
        reserved_seats: Number(users[3]),
      },
    };
  }
  const units = /^PLAN_LIMIT_UNITS:(\d+):(\d+)/.exec(message);
  if (units) {
    return {
      code: 'PLAN_LIMIT_UNITS',
      details: { max_units: Number(units[1]), usage: Number(units[2]) },
    };
  }
  return null;
}

describe('hubCapacity plan limit parse', () => {
  it('parseia PLAN_LIMIT_USERS com reservas', () => {
    const parsed = parsePlanLimitError('PLAN_LIMIT_USERS:7:8:1');
    expect(parsed?.code).toBe('PLAN_LIMIT_USERS');
    expect(parsed?.details).toEqual({
      max_users: 7,
      consumed_seats: 8,
      reserved_seats: 1,
    });
  });

  it('parseia PLAN_LIMIT_UNITS', () => {
    const parsed = parsePlanLimitError('PLAN_LIMIT_UNITS:1:1');
    expect(parsed?.code).toBe('PLAN_LIMIT_UNITS');
    expect(parsed?.details).toEqual({ max_units: 1, usage: 1 });
  });

  it('ignora mensagens desconhecidas', () => {
    expect(parsePlanLimitError('other')).toBeNull();
  });
});
