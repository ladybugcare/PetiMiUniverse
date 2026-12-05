import { createHash } from 'node:crypto';
import { z } from 'zod';

const uuidStr = z.string().uuid();

/** Inclusão de serviço avulso em recebível (pending puro) ou cobrança complementar (pago/parcial). */
export const receivableServiceLineSchema = z
  .object({
    clinic_id: uuidStr,
    hub_service_type_id: uuidStr,
    pet_id: uuidStr.optional().nullable(),
    quantity: z.number().positive().max(9999),
    unit_sale_amount: z.number().min(0),
    description: z.string().trim().max(300).optional().nullable(),
    reason: z.string().trim().min(3, 'Informe o motivo (mín. 3 caracteres)').max(500),
    idempotency_key: uuidStr.optional(),
  })
  .strict();

export type ReceivableServiceLineInput = z.infer<typeof receivableServiceLineSchema>;

export const receivableServiceLineRemoveSchema = z
  .object({
    clinic_id: uuidStr,
    reason: z.string().trim().min(3, 'Informe o motivo (mín. 3 caracteres)').max(500),
    idempotency_key: uuidStr.optional(),
  })
  .strict();

export function roundMoney(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function receivableStatusAcceptsServiceLine(status: string): boolean {
  return !['cancelled', 'refunded'].includes(String(status));
}

/**
 * Classifica um recebível como "pending puro": sem pagamentos (posted ou reversed),
 * sem ajustes financeiros, sem eventos de devolução física e returned_amount = 0.
 */
export function isPurePendingReceivableSnapshot(opts: {
  status?: string | null;
  returnedAmount?: number | null;
  paymentsCount: number;
  adjustmentsCount: number;
  returnEventsCount: number;
}): boolean {
  return (
    String(opts.status ?? '') === 'pending' &&
    Number(opts.returnedAmount ?? 0) <= 0.009 &&
    opts.paymentsCount === 0 &&
    opts.adjustmentsCount === 0 &&
    opts.returnEventsCount === 0
  );
}

/**
 * Somente linhas avulsas de serviço (sem comanda_item_id nem source_line_id)
 * podem ser removidas em recebível pending puro.
 */
export function isRemovableManualServiceLine(line: {
  line_kind?: string | null;
  hub_service_type_id?: string | null;
  hub_inventory_item_id?: string | null;
  comanda_item_id?: string | null;
  source_line_id?: string | null;
}): boolean {
  return (
    String(line.line_kind ?? '') === 'manual' &&
    Boolean(line.hub_service_type_id) &&
    !line.hub_inventory_item_id &&
    !line.comanda_item_id &&
    !line.source_line_id
  );
}

/**
 * Somente linhas avulsas de produto (sem comanda_item_id nem source_line_id)
 * podem ser removidas em recebível pending puro.
 */
export function isRemovableManualProductLine(line: {
  line_kind?: string | null;
  comanda_item_id?: string | null;
  source_line_id?: string | null;
}): boolean {
  return (
    String(line.line_kind ?? '') === 'product' &&
    !line.comanda_item_id &&
    !line.source_line_id
  );
}

function canonicalizeValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const v = obj[key];
      if (v !== undefined) sorted[key] = canonicalizeValue(v);
    }
    return sorted;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Number(val.toFixed(6));
  }
  return val;
}

/** Hash SHA-256 canônico do payload para validar reutilização segura de idempotency_key. */
export function computeCanonicalPayloadHash(payload: unknown): string {
  const serialized = JSON.stringify(canonicalizeValue(payload));
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

/** Extrai e valida UUID de idempotência do body, query ou headers HTTP (Idempotency-Key / x-idempotency-key). */
export function resolveIdempotencyKey(opts: {
  bodyKey?: unknown;
  queryKey?: unknown;
  headerKey?: unknown;
}): string | null {
  const raw = opts.bodyKey ?? opts.queryKey ?? opts.headerKey;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const parsed = uuidStr.safeParse(trimmed);
  return parsed.success ? parsed.data : null;
}

export function buildServiceLineEventBody(opts: {
  description: string;
  quantity: number;
  lineTotal: number;
  reason: string;
}): string {
  const total = opts.lineTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  return `${opts.description.trim()} · ${opts.quantity} un. · Total ${total} · Motivo: ${opts.reason.trim()}`;
}
