import { describe, expect, it } from 'vitest';
import { mergeOriginKeySets } from '../hubOriginAliasKeys';

describe('mergeOriginKeySets', () => {
  it('une aliases de boarding e grooming sem perder a chave original', () => {
    const merged = mergeOriginKeySets(
      ['appointment:a1', 'grooming_session:g1'],
      ['appointment:a1', 'boarding_reservation:b1'],
    );
    expect([...merged].sort()).toEqual([
      'appointment:a1',
      'boarding_reservation:b1',
      'grooming_session:g1',
    ]);
  });
});
