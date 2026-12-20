import { describe, expect, it } from 'vitest';
import {
  isTapQrHttpsUrl,
  shouldShowTapCta,
  tapPanelPhase,
  tapStatusLabel,
  tokenFromTapQrUrl,
} from './recebeTapUi';

describe('recebeTapUi', () => {
  it('CTA Tap só em comanda com canal ligado', () => {
    expect(shouldShowTapCta({ sourceType: 'comanda', tapEnabled: true, canCreate: true })).toBe(true);
    expect(shouldShowTapCta({ sourceType: 'charge_bundle', tapEnabled: true, canCreate: true })).toBe(
      false,
    );
    expect(shouldShowTapCta({ sourceType: 'comanda', tapEnabled: false, canCreate: true })).toBe(false);
  });

  it('QR é HTTPS do Hub, sem deeplink InfinitePay', () => {
    const url = 'https://hub-staging.petmi.app/hub/recebe/tap/abcToken';
    expect(isTapQrHttpsUrl(url)).toBe(true);
    expect(isTapQrHttpsUrl('infinitepaydash://infinitetap-app?amount=100')).toBe(false);
    expect(tokenFromTapQrUrl(url)).toBe('abcToken');
  });

  it('retorno pede confirmação e não marca pago sozinho', () => {
    expect(
      tapPanelPhase({ intentStatus: 'open', handoffStatus: 'returned', hasReturnNsu: true }),
    ).toBe('needs_confirm');
    expect(tapStatusLabel('needs_confirm')).toContain('confirme');
    expect(tapPanelPhase({ intentStatus: 'open', allocated: true })).toBe('allocated');
  });
});
