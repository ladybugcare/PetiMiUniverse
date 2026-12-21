/**
 * Sentry opcional na API. Sem SENTRY_DSN a app sobe normalmente.
 */
let sentryEnabled = false;

const SENSITIVE_KEYS = new Set([
  'token',
  'device_key',
  'return_credential',
  'rt',
  'authorization',
  'cookie',
  'merchant_document',
  'doc_number',
]);

export function scrubSensitive<T>(value: T): T {
  if (typeof value === 'string') {
    return value
      .replace(/(\/hub\/recebe\/tap\/)(?!retorno(?:[/?#]|$))[^/?#\s"']+/g, '$1[removido]')
      .replace(/([?&](?:rt|handoff|token)=)[^&#\s"']+/g, '$1[removido]') as T;
  }
  if (Array.isArray(value)) return value.map((item) => scrubSensitive(item)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? '[removido]' : scrubSensitive(item);
    }
    return out as T;
  }
  return value;
}

export async function initSentry(): Promise<void> {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) return;

  try {
    const Sentry = await import('@sentry/node');
    Sentry.init({
      dsn,
      environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
      tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE || 0),
      sendDefaultPii: false,
      beforeSend(event) {
        return scrubSensitive(event);
      },
      beforeBreadcrumb(breadcrumb) {
        return scrubSensitive(breadcrumb);
      },
    });
    sentryEnabled = true;
  } catch (e) {
    console.warn('[sentry] @sentry/node indisponível — seguindo sem telemetria', e);
  }
}

export async function captureException(
  err: unknown,
  context?: Record<string, unknown>,
): Promise<void> {
  if (!sentryEnabled) return;
  try {
    const Sentry = await import('@sentry/node');
    Sentry.withScope((scope) => {
      if (context) {
        Object.entries(context).forEach(([k, v]) => {
          scope.setExtra(k, v);
        });
      }
      Sentry.captureException(err);
    });
  } catch {
    /* ignore */
  }
}

export function isSentryEnabled(): boolean {
  return sentryEnabled;
}
