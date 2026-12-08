/**
 * Smoke financeiro real — Banho Premium R$170 + Desembolo R$100 (saldo misto).
 *
 * Não usa mock. Contra a API configurada em E2E_API_URL (staging após o SHA).
 *
 *   E2E_API_URL=https://backend-staging-334260f3.up.railway.app \
 *   E2E_ALLOW_REMOTE_API=1 \
 *   npx playwright test --config=playwright.settle.config.ts
 */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { hubApi } from './helpers/etapaA/apiHub';
import { loginQaToken } from './helpers/etapaA/authApi';
import { QA_CLINIC_ID, QA_UNIT_ID } from './helpers/etapaA/constants';

type Item = { id: string; description: string; line_total: number };
type Detail = {
  comanda?: { id?: string; status?: string };
  items?: Item[];
  balance_due?: number;
  active_receivable_ids?: string[];
  payments?: Array<{ id: string; amount: number; status: string; payment_transaction_id?: string | null }>;
};

test.describe('settle staging — Banho Premium 170 + Desembolo 100', () => {
  test('saldo misto: residual 100 + aberto 100 liquidados numa transação', async () => {
    const token = await loginQaToken();
    const opened = await hubApi<Detail>(token, '/api/hub/comandas/open', {
      method: 'POST',
      body: {
        clinic_id: QA_CLINIC_ID,
        unit_id: QA_UNIT_ID,
        origin_type: 'manual',
        origin_id: randomUUID(),
        manual_lines: [{ description: 'Banho Premium', quantity: 1, unit_amount: 170 }],
      },
    });
    const comandaId = String(opened.comanda?.id ?? '');
    expect(comandaId).toBeTruthy();

    const detail = await hubApi<Detail>(
      token,
      `/api/hub/comandas/${comandaId}?clinic_id=${QA_CLINIC_ID}`,
    );
    const banho = (detail.items ?? []).find((it) => /banho premium/i.test(it.description));
    expect(banho?.id).toBeTruthy();
    expect(Number(banho?.line_total)).toBeCloseTo(170, 2);

    const billed = await hubApi<{ receivable_ids?: string[] }>(
      token,
      `/api/hub/comandas/${comandaId}/checkout`,
      {
        method: 'POST',
        body: {
          clinic_id: QA_CLINIC_ID,
          grouping: 'all',
          action: 'leave_pending',
          due_date: new Date().toISOString().slice(0, 10),
        },
      },
    );
    const receivableId = billed.receivable_ids?.[0];
    expect(receivableId).toBeTruthy();

    await hubApi(token, `/api/hub/finance/receivables/${receivableId}/payments`, {
      method: 'POST',
      body: {
        clinic_id: QA_CLINIC_ID,
        amount: 70,
        payment_method: 'pix',
        idempotency_key: randomUUID(),
      },
    });

    await hubApi(token, `/api/hub/comandas/${comandaId}/items`, {
      method: 'POST',
      body: {
        clinic_id: QA_CLINIC_ID,
        edit_context: 'financeiro',
        items: [
          {
            description: 'Desembolo',
            quantity: 1,
            unit_amount: 100,
            item_kind: 'service',
          },
        ],
      },
    });
    const withExtra = await hubApi<Detail>(
      token,
      `/api/hub/comandas/${comandaId}?clinic_id=${QA_CLINIC_ID}`,
    );
    const desembolo = (withExtra.items ?? []).find((it) => /desembolo/i.test(it.description));
    expect(desembolo?.id).toBeTruthy();
    expect(Number(desembolo?.line_total)).toBeCloseTo(100, 2);

    const preview = await hubApi<{
      balance_due: number;
      settle_available: boolean;
      preview_token: string;
      open_items: Array<{ id: string; line_total: number }>;
      receivables: Array<{ receivable_id: string; balance_amount: number }>;
    }>(token, `/api/hub/comandas/${comandaId}/settlement-preview?clinic_id=${QA_CLINIC_ID}`);

    expect(preview.settle_available).toBe(true);
    expect(preview.balance_due).toBeCloseTo(200, 2);
    expect(preview.open_items.some((it) => it.id === desembolo!.id)).toBe(true);
    const residual = preview.receivables.find((r) => r.receivable_id === receivableId);
    expect(residual?.balance_amount).toBeCloseTo(100, 2);

    const payTx = randomUUID();
    const settled = await hubApi<{
      receivable_ids: string[];
      payment_ids: string[];
      replayed?: boolean;
    }>(token, `/api/hub/comandas/${comandaId}/settle`, {
      method: 'POST',
      body: {
        clinic_id: QA_CLINIC_ID,
        idempotency_key: randomUUID(),
        mode: 'receive',
        preview_token: preview.preview_token,
        expected_balance_due: preview.balance_due,
        grouping: 'all',
        acknowledge_active_payment_link: true,
        payments: [
          {
            payment_transaction_id: payTx,
            amount: preview.balance_due,
            payment_method: 'pix',
            installments: 1,
          },
        ],
      },
    });
    expect(settled.replayed).not.toBe(true);
    expect(settled.payment_ids.length).toBeGreaterThanOrEqual(1);

    const after = await hubApi<Detail>(
      token,
      `/api/hub/comandas/${comandaId}?clinic_id=${QA_CLINIC_ID}`,
    );
    expect(Number(after.balance_due ?? 0)).toBeLessThanOrEqual(0.02);

    const pays = (after.payments ?? []).filter((p) => p.status === 'posted');
    const received = pays.reduce((s, p) => s + Number(p.amount), 0);
    // 70 (parcial do Banho) + 200 (settle do residual + Desembolo) = 270
    expect(received).toBeCloseTo(270, 2);

    const today = new Date().toISOString().slice(0, 10);
    const listed = await hubApi<{
      payments: Array<{
        amount: number;
        status: string;
        payment_transaction_id: string | null;
        receivable: { comanda_id: string | null } | null;
      }>;
    }>(
      token,
      `/api/hub/finance/payments?clinic_id=${QA_CLINIC_ID}&unit_id=${QA_UNIT_ID}&from=${today}&to=${today}`,
    );
    const mine = listed.payments.filter((p) => p.receivable?.comanda_id === comandaId);
    expect(mine.reduce((s, p) => s + Number(p.amount), 0)).toBeCloseTo(270, 2);
    const shared = mine.filter((p) => p.payment_transaction_id === payTx);
    expect(shared.length).toBeGreaterThanOrEqual(2);
    expect(shared.reduce((s, p) => s + Number(p.amount), 0)).toBeCloseTo(200, 2);
    const legacy = mine.filter((p) => p.payment_transaction_id == null);
    expect(legacy.reduce((s, p) => s + Number(p.amount), 0)).toBeCloseTo(70, 2);
  });
});
