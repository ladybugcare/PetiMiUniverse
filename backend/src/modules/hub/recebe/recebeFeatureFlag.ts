/**
 * Kill switch Petmi Recebe — independente de is_beta / entitlements.
 * HUB_RECEBE_ENABLED deve ser exatamente 'true'.
 */

export type RecebeFeatureAccess = {
  enabled: boolean;
  denyReason: 'FLAG_DISABLED' | 'FLAG_INVALID' | null;
};

export function evaluateRecebeFeatureFlag(
  env: NodeJS.ProcessEnv = process.env,
): RecebeFeatureAccess {
  const raw = env.HUB_RECEBE_ENABLED;
  if (raw == null || String(raw).trim() === '') {
    return { enabled: false, denyReason: 'FLAG_DISABLED' };
  }
  if (String(raw).trim() !== 'true') {
    return { enabled: false, denyReason: 'FLAG_INVALID' };
  }
  return { enabled: true, denyReason: null };
}

export function isRecebeFeatureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return evaluateRecebeFeatureFlag(env).enabled;
}
