import { isFounderProgramMember, withFounderProgramMember } from '../hubFounderProgram.js';

describe('hubFounderProgram', () => {
  it('reconhece founder_program_member explícito', () => {
    expect(
      isFounderProgramMember({
        is_beta: false,
        status: 'active',
        access_grant_origin: 'special_contract',
        access_grant_conditions: { founder_program_member: true },
      }),
    ).toBe(true);
  });

  it('reconhece histórico founder_beta após pagamento', () => {
    expect(
      isFounderProgramMember({
        is_beta: false,
        status: 'active',
        access_grant_origin: 'special_contract',
        access_grant_conditions: {
          origin_history: [{ origin: 'founder_beta', at: '2026-01-01' }],
        },
      }),
    ).toBe(true);
  });

  it('não marca clínica sem rastro de Fundador', () => {
    expect(
      isFounderProgramMember({
        is_beta: false,
        status: 'active',
        access_grant_origin: 'paid_contract',
        access_grant_conditions: {},
      }),
    ).toBe(false);
  });

  it('withFounderProgramMember é idempotente', () => {
    const once = withFounderProgramMember({ a: 1 });
    expect(once.founder_program_member).toBe(true);
    expect(withFounderProgramMember(once).founder_program_member).toBe(true);
  });
});
