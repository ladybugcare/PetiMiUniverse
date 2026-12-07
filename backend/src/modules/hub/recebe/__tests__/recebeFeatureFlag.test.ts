import { evaluateRecebeFeatureFlag } from '../recebeFeatureFlag.js';

describe('evaluateRecebeFeatureFlag', () => {
  it('fail-closed sem env', () => {
    expect(evaluateRecebeFeatureFlag({}).enabled).toBe(false);
  });

  it('só aceita exact true', () => {
    expect(evaluateRecebeFeatureFlag({ HUB_RECEBE_ENABLED: 'true' }).enabled).toBe(true);
    expect(evaluateRecebeFeatureFlag({ HUB_RECEBE_ENABLED: 'TRUE' }).enabled).toBe(false);
    expect(evaluateRecebeFeatureFlag({ HUB_RECEBE_ENABLED: '1' }).enabled).toBe(false);
  });
});
