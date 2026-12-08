import { describe, expect, it } from 'vitest';
import { shouldShowPublicPayCta } from './publicPayCta';

describe('shouldShowPublicPayCta', () => {
  it('mostra CTA com saldo e URL', () => {
    expect(shouldShowPublicPayCta(10, 'https://checkout.infinitepay.io/x')).toBe(true);
  });

  it('esconde sem link gerado', () => {
    expect(shouldShowPublicPayCta(10, null)).toBe(false);
    expect(shouldShowPublicPayCta(10, undefined)).toBe(false);
    expect(shouldShowPublicPayCta(10, '')).toBe(false);
    expect(shouldShowPublicPayCta(10, '   ')).toBe(false);
  });

  it('esconde após quitação (saldo zero)', () => {
    expect(shouldShowPublicPayCta(0, 'https://checkout.infinitepay.io/x')).toBe(false);
    expect(shouldShowPublicPayCta(0.001, 'https://checkout.infinitepay.io/x')).toBe(false);
  });
});
