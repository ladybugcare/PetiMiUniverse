/**
 * Kill switch do canal InfiniteTap — independente do checkout por link.
 * HUB_RECEBE_TAP_ENABLED deve ser exatamente 'true'.
 */

export type RecebeTapFeatureAccess = {
  enabled: boolean;
  denyReason: 'FLAG_DISABLED' | 'FLAG_INVALID' | null;
};

export function evaluateRecebeTapFeatureFlag(
  env: NodeJS.ProcessEnv = process.env,
): RecebeTapFeatureAccess {
  const raw = env.HUB_RECEBE_TAP_ENABLED;
  if (raw == null || String(raw).trim() === '') {
    return { enabled: false, denyReason: 'FLAG_DISABLED' };
  }
  if (String(raw).trim() !== 'true') {
    return { enabled: false, denyReason: 'FLAG_INVALID' };
  }
  return { enabled: true, denyReason: null };
}

export function isRecebeTapFeatureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return evaluateRecebeTapFeatureFlag(env).enabled;
}
