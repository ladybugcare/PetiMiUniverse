import { createHash } from 'crypto';

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/** Chave de replay: header do cliente, ou hash de conexão + tool + args + janela de 10 min. */
export function buildMcpIdempotencyKey(opts: {
  headerKey?: string | null;
  connectionId: string;
  tool: string;
  args: unknown;
  nowMs?: number;
}): { key: string; requestHash: string } {
  const requestHash = createHash('sha256')
    .update(
      stableStringify({
        connectionId: opts.connectionId,
        tool: opts.tool,
        args: opts.args ?? {},
      }),
    )
    .digest('hex');
  const header = opts.headerKey?.trim();
  if (header) return { key: header, requestHash };
  const window = Math.floor((opts.nowMs ?? Date.now()) / (10 * 60 * 1000));
  const key = createHash('sha256').update(`${requestHash}:${window}`).digest('hex');
  return { key, requestHash };
}
