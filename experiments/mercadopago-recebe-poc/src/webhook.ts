import crypto from 'node:crypto';

export function buildSignatureManifest(input: {
  dataId: string;
  requestId: string;
  ts: string;
}): string {
  const parts: string[] = [];
  if (input.dataId) {
    const id = /^[a-z0-9]+$/i.test(input.dataId) ? input.dataId.toLowerCase() : input.dataId;
    parts.push(`id:${id};`);
  }
  if (input.requestId) parts.push(`request-id:${input.requestId};`);
  if (input.ts) parts.push(`ts:${input.ts};`);
  return parts.join('');
}

export function parseSignatureHeader(header: string): { ts: string; v1: string } | null {
  const values: Record<string, string> = {};
  for (const part of header.split(',')) {
    const [key, ...rest] = part.split('=');
    if (!key || rest.length === 0) continue;
    values[key.trim()] = rest.join('=').trim();
  }
  if (!values.ts || !values.v1) return null;
  return { ts: values.ts, v1: values.v1 };
}

export function verifyWebhookSignature(input: {
  secret: string;
  signatureHeader: string;
  requestId: string;
  dataId: string;
}): boolean {
  if (!input.secret) return false;
  const parsed = parseSignatureHeader(input.signatureHeader);
  if (!parsed) return false;
  const manifest = buildSignatureManifest({
    dataId: input.dataId,
    requestId: input.requestId,
    ts: parsed.ts,
  });
  const expected = crypto.createHmac('sha256', input.secret).update(manifest).digest('hex');
  const received = Buffer.from(parsed.v1, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (received.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(received, expectedBuffer);
}
