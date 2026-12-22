import { assertAllowedUrl } from './guards.ts';
import { sanitize } from './sanitize.ts';
import { saveEvidence } from './storage.ts';

export interface ApiResult {
  ok: boolean;
  status: number;
  body: unknown;
  evidenceFile: string;
}

export async function callApi(input: {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
  evidenceName: string;
  query?: Record<string, string>;
}): Promise<ApiResult> {
  const url = new URL(`https://api.mercadopago.com${input.path}`);
  for (const [key, value] of Object.entries(input.query ?? {})) {
    url.searchParams.set(key, value);
  }
  assertAllowedUrl(url.toString());

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...input.headers,
  };
  if (input.token) headers.Authorization = `Bearer ${input.token}`;
  if (input.body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(url, {
    method: input.method,
    headers,
    body: input.body === undefined ? undefined : JSON.stringify(input.body),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });

  const text = await response.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }

  const evidenceFile = saveEvidence(input.evidenceName, {
    request: {
      method: input.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      headers: input.headers ?? {},
      body: input.body ?? null,
    },
    response: {
      status: response.status,
      body,
    },
  });

  return {
    ok: response.ok,
    status: response.status,
    body,
    evidenceFile,
  };
}

export function printResult(label: string, result: ApiResult): void {
  console.log(`\n${label}`);
  console.log(`HTTP ${result.status}`);
  console.log(JSON.stringify(sanitize(result.body), null, 2));
  console.log(`Evidência sanitizada: ${result.evidenceFile}`);
}
