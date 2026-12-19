/**
 * HTTP layer do settle (G-04): preview, settle atômico e reconcile de efeitos eventuais.
 */

import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hubPaymentMethodSchema } from './hubPaymentMethods.js';
import {
  resolveIdempotencyKey,
} from './hubReceivableServiceLine.js';
import {
  getSettlementPreview,
  reconcileSettlementEffects,
  settleComanda,
  SettlementError,
} from './comandaSettlementService.js';
import {
  isComandaSettleV1Enabled,
  type SettlementPaymentLineInput,
} from './comandaSettlementTypes.js';
import {
  buildSettlementBillGroups,
  getHubComandaDetailPayload,
} from './hubComandasController.js';
import {
  extractCronSecretFromRequest,
  verifyCronSecret,
} from './cashSessionCloseService.js';

const uuidStr = z.string().uuid();

/** GET /hub/comandas/:id/settlement-preview */
export const getHubComandaSettlementPreview = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinicParsed = uuidStr.safeParse(req.query.clinic_id);
    if (!idParsed.success || !clinicParsed.success) {
      return res.status(400).json({ error: 'id e clinic_id (UUID) obrigatórios' });
    }
    const originCheckRaw = String(req.query.origin_check ?? '1');
    const preview = await getSettlementPreview({
      clinicId: clinicParsed.data,
      comandaId: idParsed.data,
      includeOriginCheck: originCheckRaw !== '0',
    });
    return res.json(preview);
  } catch (e: unknown) {
    const err = e as Error & { status?: number };
    if (err.status === 404 || err.message === 'NOT_FOUND') {
      return res.status(404).json({ error: 'Comanda não encontrada', code: 'NOT_FOUND' });
    }
    console.error('getHubComandaSettlementPreview', e);
    return res.status(500).json({ error: err.message || 'Erro interno' });
  }
};

const settleBodySchema = z
  .object({
    clinic_id: uuidStr,
    idempotency_key: uuidStr.optional().nullable(),
    mode: z.enum(['receive', 'bill_only']),
    preview_token: z.string().min(1),
    expected_balance_due: z.number(),
    acknowledge_active_payment_link: z.boolean().optional(),
    grouping: z.enum(['all', 'by_pet', 'manual']).optional().default('all'),
    manual_groups: z.array(z.object({ item_ids: z.array(uuidStr) })).optional(),
    tutor_items_group_index: z.number().int().min(0).optional().nullable(),
    due_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .nullable(),
    sale_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .nullable(),
    sale_date_reason: z.string().trim().max(2000).optional().nullable(),
    cash_disposition: z.enum(['drawer_today', 'already_closed']).optional().nullable(),
    payments: z
      .array(
        z
          .object({
            amount: z.number().positive(),
            payment_method: hubPaymentMethodSchema,
            cash_session_id: uuidStr.optional().nullable(),
            installments: z.number().int().min(1).max(99).optional(),
            tendered_amount: z.number().positive().optional().nullable(),
            payment_transaction_id: uuidStr.optional(),
            notes: z.string().trim().max(2000).optional().nullable(),
            card_fee_rate_percent: z.number().optional().nullable(),
            card_fee_amount: z.number().optional().nullable(),
            net_amount: z.number().optional().nullable(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

/** POST /hub/comandas/:id/settle */
export const postHubComandaSettle = async (req: Request, res: Response) => {
  try {
    if (!isComandaSettleV1Enabled()) {
      return res.status(503).json({
        error:
          'Fechamento atômico (settle v1) desabilitado. Use /checkout para faturar e cobre títulos individualmente.',
        code: 'SETTLE_DISABLED',
      });
    }

    const idParsed = uuidStr.safeParse(req.params.id);
    const parsed = settleBodySchema.safeParse(req.body);
    if (!idParsed.success) {
      return res.status(400).json({ error: 'id inválido' });
    }
    if (!parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.error.flatten() });
    }
    const comandaId = idParsed.data;
    const body = parsed.data;

    const idempotencyKey = resolveIdempotencyKey({
      bodyKey: body.idempotency_key,
      headerKey: (req.headers['idempotency-key'] ?? req.headers['x-idempotency-key']) as string | undefined,
    });
    if (!idempotencyKey) {
      return res.status(400).json({ error: 'idempotency_key (UUID) obrigatória' });
    }

    // Carrega detalhe para montar grupos e identificar unidade/guardião
    let detail: Awaited<ReturnType<typeof getHubComandaDetailPayload>>;
    try {
      detail = await getHubComandaDetailPayload(comandaId, body.clinic_id);
    } catch (e: unknown) {
      if ((e as Error).message === 'NOT_FOUND') {
        return res.status(404).json({ error: 'Comanda não encontrada', code: 'NOT_FOUND' });
      }
      throw e;
    }

    const comanda = detail.comanda as Record<string, unknown>;
    if (String(comanda.status) !== 'aberta') {
      return res.status(409).json({ error: 'Comanda não está aberta', code: 'COMANDA_NOT_OPEN' });
    }

    const openItemIds = (detail.open_item_ids as string[]) ?? [];
    const hasOpenItems = openItemIds.length > 0;

    // Monta bill groups a partir dos itens abertos (se houver).
    let billGroups: Awaited<ReturnType<typeof buildSettlementBillGroups>>;
    if (hasOpenItems) {
      billGroups = await buildSettlementBillGroups({
        clinicId: body.clinic_id,
        comandaId,
        detail,
        grouping: body.grouping,
        manualGroups: body.manual_groups ?? null,
        tutorItemsGroupIndex: body.tutor_items_group_index ?? null,
        dueDate: body.mode === 'bill_only' ? body.due_date ?? null : null,
        userId: req.user?.id ?? null,
      });
      if (!billGroups.ok) {
        return res
          .status(billGroups.status)
          .json({ error: billGroups.error, ...(billGroups.code ? { code: billGroups.code } : {}) });
      }
    } else {
      billGroups = { ok: true, groups: [], stockOuts: [], nonEmptyGroupIndices: [] };
    }

    // payments: garante payment_transaction_id por linha (identifica transação real).
    const payments: SettlementPaymentLineInput[] = (body.payments ?? []).map((p) => ({
      payment_transaction_id: p.payment_transaction_id || randomUUID(),
      amount: p.amount,
      payment_method: p.payment_method,
      cash_session_id: p.cash_session_id ?? null,
      installments: p.installments ?? 1,
      tendered_amount: p.tendered_amount ?? null,
      notes: p.notes ?? null,
      card_fee_rate_percent: p.card_fee_rate_percent ?? null,
      card_fee_amount: p.card_fee_amount ?? null,
      net_amount: p.net_amount ?? null,
    }));

    try {
      const result = await settleComanda({
        clinicId: body.clinic_id,
        comandaId,
        idempotencyKey,
        mode: body.mode,
        previewToken: body.preview_token,
        expectedBalanceDue: body.expected_balance_due,
        payments,
        groups: billGroups.groups,
        stockOuts: billGroups.stockOuts,
        actorUserId: req.user?.id ?? null,
        unitId: (comanda.unit_id as string | null) ?? null,
        acknowledgeActivePaymentLink: body.acknowledge_active_payment_link,
        saleDate: body.sale_date ?? null,
        saleDateReason: body.sale_date_reason ?? null,
        cashDisposition: body.cash_disposition ?? null,
      });

      // Devolve detail atualizado para a UI (cliente evita re-fetch).
      let refreshedDetail: unknown = null;
      try {
        refreshedDetail = await getHubComandaDetailPayload(comandaId, body.clinic_id);
      } catch {
        refreshedDetail = null;
      }
      return res.status(201).json({ ...result, detail: refreshedDetail });
    } catch (e: unknown) {
      if (e instanceof SettlementError) {
        const body: Record<string, unknown> = { error: e.message, code: e.code };
        if (e.details) body.details = e.details;
        return res.status(e.status).json(body);
      }
      throw e;
    }
  } catch (e: unknown) {
    console.error('postHubComandaSettle', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/**
 * POST /hub/comandas/settlement-effects/reconcile
 * Cron: reaplica efeitos eventuais (auto-close, mark paid, ...) para comandas com marker pendente.
 */
export const postHubComandaSettlementEffectsReconcile = async (req: Request, res: Response) => {
  try {
    const provided = extractCronSecretFromRequest(req.headers as {
      authorization?: string;
      'x-cron-secret'?: string;
    });
    const expected = process.env.CRON_SECRET;
    if (!verifyCronSecret(provided, expected)) {
      return res.status(401).json({ error: 'Não autorizado' });
    }
    const result = await reconcileSettlementEffects();
    return res.json(result);
  } catch (e: unknown) {
    console.error('postHubComandaSettlementEffectsReconcile', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};
