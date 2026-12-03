import { z } from 'zod';

const uuidStr = z.string().uuid();

/** Inclusão de serviço avulso em recebível existente (gestão de cobrança — CADMIN). */
export const receivableServiceLineSchema = z
  .object({
    clinic_id: uuidStr,
    hub_service_type_id: uuidStr,
    pet_id: uuidStr.optional().nullable(),
    quantity: z.number().positive().max(9999),
    unit_sale_amount: z.number().min(0),
    description: z.string().trim().max(300).optional().nullable(),
    reason: z.string().trim().min(3, 'Informe o motivo (mín. 3 caracteres)').max(500),
  })
  .strict();

export type ReceivableServiceLineInput = z.infer<typeof receivableServiceLineSchema>;

export const receivableServiceLineRemoveSchema = z
  .object({
    clinic_id: uuidStr,
    reason: z.string().trim().min(3, 'Informe o motivo (mín. 3 caracteres)').max(500),
  })
  .strict();

export function roundMoney(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function receivableStatusAcceptsServiceLine(status: string): boolean {
  return !['cancelled', 'refunded'].includes(String(status));
}

/** Somente linhas avulsas de serviço (inclusão via gestão de cobrança) podem ser removidas por esta rota. */
export function isRemovableManualServiceLine(line: {
  line_kind?: string | null;
  hub_service_type_id?: string | null;
  hub_inventory_item_id?: string | null;
}): boolean {
  return (
    String(line.line_kind ?? '') === 'manual' &&
    Boolean(line.hub_service_type_id) &&
    !line.hub_inventory_item_id
  );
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
