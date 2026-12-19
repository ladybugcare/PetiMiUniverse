import { describe, expect, it } from 'vitest';
import {
  coalesceUnbilledCount,
  resetUnbilledCountInflightForTests,
  unbilledCountCacheKey,
} from '../hubUnbilledCount';

describe('coalesceUnbilledCount', () => {
  it('compartilha a mesma varredura enquanto a contagem ainda está em voo', async () => {
    resetUnbilledCountInflightForTests();
    let calls = 0;
    let release: (n: number) => void = () => undefined;
    const factory = () => {
      calls += 1;
      return new Promise<number>((resolve) => {
        release = resolve;
      });
    };
    const key = unbilledCountCacheKey('clinic', 'unit');
    const a = coalesceUnbilledCount(key, factory);
    const b = coalesceUnbilledCount(key, factory);
    expect(calls).toBe(1);
    release(7);
    await expect(Promise.all([a, b])).resolves.toEqual([7, 7]);
  });

  it('recalcula depois que a chamada anterior termina', async () => {
    resetUnbilledCountInflightForTests();
    let calls = 0;
    const factory = async () => {
      calls += 1;
      return calls;
    };
    const key = unbilledCountCacheKey('clinic', 'unit');
    await expect(coalesceUnbilledCount(key, factory)).resolves.toBe(1);
    await expect(coalesceUnbilledCount(key, factory)).resolves.toBe(2);
  });
});
