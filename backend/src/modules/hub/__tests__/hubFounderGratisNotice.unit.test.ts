import { describe, expect, it } from 'vitest';
import { subscriptionUserFacingNotice } from '../hubCommercialAccess.js';

function freeUntilInDays(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

describe('founderGratisExpiringNotice', () => {
  it('avisa em janela de 30 dias', () => {
    const n = subscriptionUserFacingNotice({
      status: 'beta',
      access_mode: 'full',
      founder_program_member: true,
      beta_free_until: freeUntilInDays(28),
    });
    expect(n?.code).toBe('founder_gratis_ends_30d');
  });

  it('avisa em janela de 15 dias', () => {
    const n = subscriptionUserFacingNotice({
      status: 'beta',
      access_mode: 'full',
      founder_program_member: true,
      beta_free_until: freeUntilInDays(12),
    });
    expect(n?.code).toBe('founder_gratis_ends_15d');
  });

  it('avisa em janela de 7 dias', () => {
    const n = subscriptionUserFacingNotice({
      status: 'beta',
      access_mode: 'full',
      founder_program_member: true,
      beta_free_until: freeUntilInDays(5),
    });
    expect(n?.code).toBe('founder_gratis_ends_7d');
  });

  it('sem prazo definido não gera aviso de encerramento', () => {
    const n = subscriptionUserFacingNotice({
      status: 'beta',
      access_mode: 'full',
      founder_program_member: true,
      beta_free_until: null,
    });
    expect(n).toBeNull();
  });

  it('não gera cobrança implícita na mensagem', () => {
    const n = subscriptionUserFacingNotice({
      status: 'beta',
      access_mode: 'full',
      founder_program_member: true,
      beta_free_until: freeUntilInDays(3),
    });
    expect(n?.message.toLowerCase()).toContain('não há cobrança automática');
  });
});
