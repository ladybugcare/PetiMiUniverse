import { evaluateRecebeTapFeatureFlag } from '../recebeTapFeatureFlag.js';

describe('evaluateRecebeTapFeatureFlag', () => {
  it('fail-closed sem env', () => {
    expect(evaluateRecebeTapFeatureFlag({}).enabled).toBe(false);
  });

  it('só aceita exact true', () => {
    expect(evaluateRecebeTapFeatureFlag({ HUB_RECEBE_TAP_ENABLED: 'true' }).enabled).toBe(true);
    expect(evaluateRecebeTapFeatureFlag({ HUB_RECEBE_TAP_ENABLED: 'TRUE' }).enabled).toBe(false);
    expect(evaluateRecebeTapFeatureFlag({ HUB_RECEBE_TAP_ENABLED: '1' }).enabled).toBe(false);
  });
});
