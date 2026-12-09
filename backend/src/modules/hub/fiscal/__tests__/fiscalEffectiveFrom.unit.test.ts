import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseEffectiveFrom } from '../fiscalController';

describe('parseEffectiveFrom (início de vigência de versão de perfil)', () => {
  const now = new Date('2026-12-09T15:00:00.000Z');

  it('converte AAAA-MM-DD para meia-noite de São Paulo', () => {
    assert.equal(parseEffectiveFrom('2027-01-01', now), '2027-01-01T03:00:00.000Z');
  });

  it('recusa formato, data inexistente e vigência acima de 1 ano', () => {
    assert.equal(parseEffectiveFrom('01/01/2027', now), null);
    assert.equal(parseEffectiveFrom('2027-02-30', now), null);
    assert.equal(parseEffectiveFrom('2028-06-01', now), null);
  });

  it('aceita data passada (o banco aplica a partir de agora)', () => {
    assert.equal(parseEffectiveFrom('2026-01-01', now), '2026-01-01T03:00:00.000Z');
  });
});
