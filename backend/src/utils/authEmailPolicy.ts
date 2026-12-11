/**
 * Em local e staging, contas novas já nascem confirmadas (sem fluxo de e-mail).
 * Produção continua exigindo confirmação.
 */
export function shouldAutoConfirmAuthEmail(opts?: {
  hubWebUrl?: string | null;
  frontendUrl?: string | null;
}): boolean {
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
  const railwayEnv = String(process.env.RAILWAY_ENVIRONMENT_NAME || '')
    .trim()
    .toLowerCase();
  const urls = [
    opts?.hubWebUrl,
    opts?.frontendUrl,
    process.env.HUB_WEB_URL,
    process.env.VITE_HUB_WEB_URL,
    process.env.FRONTEND_URL,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (/localhost|127\.0\.0\.1|hub-staging\.petmi\.app/.test(urls)) return true;
  if (railwayEnv === 'staging') return true;
  if (nodeEnv === 'staging' || nodeEnv === 'development' || nodeEnv === 'test' || !nodeEnv) {
    return true;
  }
  return false;
}
