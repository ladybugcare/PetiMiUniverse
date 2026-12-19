import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearSeriesEndingDismiss,
  loadSeriesEndingDismiss,
  saveSeriesEndingDismiss,
  shouldShowSeriesEndingBanner,
} from './seriesEndingBannerDismiss';

const CLINIC = 'clinic-1';
const TODAY = '2026-12-18';

function installMemoryStorage() {
  const store = new Map<string, string>();
  const memory = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: memory, configurable: true });
}

beforeEach(() => {
  installMemoryStorage();
});

afterEach(() => {
  localStorage.clear();
});

describe('shouldShowSeriesEndingBanner', () => {
  it('esconde quando não há séries', () => {
    expect(shouldShowSeriesEndingBanner([], [])).toBe(false);
  });

  it('mostra quando ainda não foi fechado', () => {
    expect(shouldShowSeriesEndingBanner(['a', 'b'], [])).toBe(true);
  });

  it('esconde se todas as séries atuais já foram fechadas', () => {
    expect(shouldShowSeriesEndingBanner(['a', 'b'], ['a', 'b', 'c'])).toBe(false);
  });

  it('reabre se aparecer uma série nova', () => {
    expect(shouldShowSeriesEndingBanner(['a', 'd'], ['a', 'b'])).toBe(true);
  });
});

describe('series ending dismiss storage', () => {
  it('persiste o fechamento no dia e ignora outro dia', () => {
    saveSeriesEndingDismiss(CLINIC, TODAY, ['s1', 's2']);
    expect(loadSeriesEndingDismiss(CLINIC, TODAY)?.seriesIds).toEqual(['s1', 's2']);
    expect(loadSeriesEndingDismiss(CLINIC, '2026-12-19')).toBeNull();
  });

  it('limpa o registro', () => {
    saveSeriesEndingDismiss(CLINIC, TODAY, ['s1']);
    clearSeriesEndingDismiss(CLINIC);
    expect(loadSeriesEndingDismiss(CLINIC, TODAY)).toBeNull();
  });
});
