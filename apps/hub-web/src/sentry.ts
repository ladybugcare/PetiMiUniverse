/**
 * Inicialização opcional do Sentry no Hub web.
 * Sem VITE_SENTRY_DSN, não carrega o SDK.
 */
/** Remove token do QR e credencial de retorno das URLs enviadas à observabilidade. */
export function redactTapUrl(value: string): string {
  return value
    .replace(/(\/hub\/recebe\/tap\/)(?!retorno(?:[/?#]|$))[^/?#\s"']+/g, '$1[removido]')
    .replace(/([?&](?:rt|handoff|token)=)[^&#\s"']+/g, '$1[removido]');
}

function scrubTapCredentials<T>(value: T): T {
  if (typeof value === 'string') return redactTapUrl(value) as T;
  if (Array.isArray(value)) return value.map((item) => scrubTapCredentials(item)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (['token', 'device_key', 'return_credential', 'rt'].includes(key)) {
        out[key] = '[removido]';
      } else {
        out[key] = scrubTapCredentials(item);
      }
    }
    return out as T;
  }
  return value;
}

export async function initHubSentry(): Promise<void> {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
  if (!dsn?.trim()) return;

  try {
    const Sentry = await import('@sentry/react');
    Sentry.init({
      dsn: dsn.trim(),
      environment:
        (import.meta.env.VITE_SENTRY_ENVIRONMENT as string | undefined) ||
        import.meta.env.MODE ||
        'development',
      tracesSampleRate: 0,
      beforeSend(event) {
        return scrubTapCredentials(event);
      },
      beforeBreadcrumb(breadcrumb) {
        return scrubTapCredentials(breadcrumb);
      },
    });
  } catch (e) {
    console.warn('[hub-sentry] pacote @sentry/react indisponível', e);
  }
}
