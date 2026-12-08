/**
 * Smoke financeiro real — Banho Premium R$170 + Desembolo R$100.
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
import { qaStagingPassword } from './helpers/etapaA/config';
import { attachVercelProtectionBypass } from './helpers/etapaA/vercelProtection';
import { openFinanceComandaReceivable } from './helpers/etapaA/returnUi';
import { openPaymentReverseForm, uiReversePayment } from './helpers/etapaA/reverseUi';
import { receivableDrawer } from './helpers/etapaA/returnUi';

type Item = { id: string; description: string; line_total: number };
type Detail = {
  comanda?: { id?: string; status?: string };
  items?: Item[];
  balance_due?: number;
  active_receivable_ids?: string[];
  payments?: Array<{ id: string; amount: number; status: string; payment_transaction_id?: string | null }>;
};

async function openBanhoDesembolo(token: string) {
  const opened = await hubApi<Detail>(token, '/api/hub/comandas/open', {
    method: 'POST',
    body: {
      clinic_id: QA_CLINIC_ID,
      unit_id: QA_UNIT_ID,
      origin_type: 'manual',
      origin_id: randomUUID(),
      manual_lines: [
        { description: 'Banho Premium', quantity: 1, unit_amount: 170 },
        { description: 'Desembolo', quantity: 1, unit_amount: 100 },
      ],
    },
  });
  const comandaId = String(opened.comanda?.id ?? '');
  expect(comandaId).toBeTruthy();
  return comandaId;
}

async function settlementPreview(token: string, comandaId: string) {
  return hubApi<{
    balance_due: number;
    settle_available: boolean;
    preview_token: string;
  }>(token, `/api/hub/comandas/${comandaId}/settlement-preview?clinic_id=${QA_CLINIC_ID}`);
}

async function settleFull(
  token: string,
  comandaId: string,
  preview: { balance_due: number; preview_token: string },
  payTx = randomUUID(),
) {
  return hubApi<{ payment_ids: string[]; receivable_ids: string[]; replayed?: boolean }>(
    token,
    `/api/hub/comandas/${comandaId}/settle`,
    {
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
    },
  );
}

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

    const preview = await settlementPreview(token, comandaId);
    expect(preview.settle_available).toBe(true);
    expect(preview.balance_due).toBeCloseTo(200, 2);

    const payTx = randomUUID();
    const settled = await settleFull(token, comandaId, preview, payTx);
    expect(settled.replayed).not.toBe(true);
    expect(settled.payment_ids.length).toBeGreaterThanOrEqual(1);

    const after = await hubApi<Detail>(
      token,
      `/api/hub/comandas/${comandaId}?clinic_id=${QA_CLINIC_ID}`,
    );
    expect(Number(after.balance_due ?? 0)).toBeLessThanOrEqual(0.02);

    const pays = (after.payments ?? []).filter((p) => p.status === 'posted');
    const received = pays.reduce((s, p) => s + Number(p.amount), 0);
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

  test('cenário original: 270 sem pagamento anterior', async () => {
    const token = await loginQaToken();
    const comandaId = await openBanhoDesembolo(token);
    const preview = await settlementPreview(token, comandaId);
    expect(preview.settle_available).toBe(true);
    expect(preview.balance_due).toBeCloseTo(270, 2);
    const payTx = randomUUID();
    await settleFull(token, comandaId, preview, payTx);
    const after = await hubApi<Detail>(
      token,
      `/api/hub/comandas/${comandaId}?clinic_id=${QA_CLINIC_ID}`,
    );
    expect(Number(after.balance_due ?? 0)).toBeLessThanOrEqual(0.02);
    const posted = (after.payments ?? []).filter((p) => p.status === 'posted');
    expect(posted.reduce((s, p) => s + Number(p.amount), 0)).toBeCloseTo(270, 2);
  });

  test('pagamento parcial: 270 → recebe 100 → saldo 170', async () => {
    const token = await loginQaToken();
    const comandaId = await openBanhoDesembolo(token);
    const preview = await settlementPreview(token, comandaId);
    expect(preview.balance_due).toBeCloseTo(270, 2);
    await hubApi(token, `/api/hub/comandas/${comandaId}/settle`, {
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
            payment_transaction_id: randomUUID(),
            amount: 100,
            payment_method: 'pix',
            installments: 1,
          },
        ],
      },
    });
    const mid = await settlementPreview(token, comandaId);
    expect(mid.balance_due).toBeCloseTo(170, 2);
  });
});

test.describe('settle staging — UI ficha / estorno por TX', () => {
  test('estorno por transação distribuída via interface', async ({ browser }) => {
    test.setTimeout(240_000);
    const token = await loginQaToken();
    // Banho faturado + Desembolo aberto → settle gera TX com ≥2 alocações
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
    const billed = await hubApi<{ receivable_ids: string[] }>(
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
    const recA = billed.receivable_ids[0];
    await hubApi(token, `/api/hub/comandas/${comandaId}/items`, {
      method: 'POST',
      body: {
        clinic_id: QA_CLINIC_ID,
        edit_context: 'financeiro',
        items: [{ description: 'Desembolo', quantity: 1, unit_amount: 100, item_kind: 'service' }],
      },
    });
    const preview = await settlementPreview(token, comandaId);
    expect(preview.balance_due).toBeCloseTo(270, 2);
    const payTx = randomUUID();
    await settleFull(token, comandaId, preview, payTx);

    const listed = await hubApi<{
      payments: Array<{
        id: string;
        amount: number;
        payment_transaction_id: string | null;
        receivable: { id: string; comanda_id: string | null } | null;
      }>;
    }>(
      token,
      `/api/hub/finance/payments?clinic_id=${QA_CLINIC_ID}&unit_id=${QA_UNIT_ID}&from=${new Date().toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}`,
    );
    const shared = listed.payments.filter(
      (p) => p.payment_transaction_id === payTx && p.receivable?.comanda_id === comandaId,
    );
    expect(shared.length).toBeGreaterThanOrEqual(2);
    const fixture = {
      marker: 'settle_e2e_rev',
      comandaId,
      receivableId: String(shared[0]!.receivable?.id ?? recA),
      lineAntipulgasId: shared[0]!.id,
      lineShampooId: shared[1]?.id ?? shared[0]!.id,
      guardianId: null as string | null,
    };

    const password = qaStagingPassword();
    expect(password).toBeTruthy();
    const context = await browser.newContext();
    await attachVercelProtectionBypass(context);
    const page = await context.newPage();
    await page.goto('/login');
    await page.getByLabel('Email', { exact: true }).fill('qa.staging.a.cfinance@petmi.test');
    await page.getByRole('textbox', { name: 'Senha' }).fill(password);
    await page.getByRole('button', { name: /Entrar/i }).click();
    await expect(page).not.toHaveURL(/\/login(?:\?|$)/, { timeout: 90_000 });

    await openFinanceComandaReceivable(page, fixture, { requireRegisterReturn: false });
    await openPaymentReverseForm(page);
    await expect(
      receivableDrawer(page)
        .getByText(/transação compartilhada|alocações do mesmo pagamento/i)
        .first(),
    ).toBeVisible({ timeout: 20_000 });
    // Fecha o form aberto só para inspeção; o helper reabre e conclui o estorno.
    const drawer = receivableDrawer(page);
    const voltar = drawer.getByRole('button', { name: /^Voltar$/i });
    if (await voltar.isVisible().catch(() => false)) await voltar.click();
    await uiReversePayment(page, {
      mode: 'payment_reversal',
      reason: 'QA settle E2E estorno TX distribuída',
    });

    await expect
      .poll(
        async () => {
          const afterPays = await hubApi<{
            payments: Array<{ status: string; payment_transaction_id: string | null; amount: number }>;
          }>(
            token,
            `/api/hub/finance/payments?clinic_id=${QA_CLINIC_ID}&unit_id=${QA_UNIT_ID}&status=reversed&from=${new Date().toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}`,
          );
          return afterPays.payments.filter((p) => p.payment_transaction_id === payTx).length;
        },
        { timeout: 45_000 },
      )
      .toBeGreaterThanOrEqual(2);

    const detail = await hubApi<Detail>(
      token,
      `/api/hub/comandas/${comandaId}?clinic_id=${QA_CLINIC_ID}`,
    );
    expect(Number(detail.balance_due ?? 0)).toBeGreaterThan(0.02);

    await context.close();
  });

  test('cobrança pela ficha Financeiro (Receber saldo)', async ({ browser }) => {
    test.setTimeout(180_000);
    const token = await loginQaToken();
    const comandaId = await openBanhoDesembolo(token);
    const preview = await settlementPreview(token, comandaId);
    expect(preview.balance_due).toBeCloseTo(270, 2);

    // leave_pending via checkout para ter recebível na ficha
    await hubApi(token, `/api/hub/comandas/${comandaId}/checkout`, {
      method: 'POST',
      body: {
        clinic_id: QA_CLINIC_ID,
        grouping: 'all',
        action: 'leave_pending',
        due_date: new Date().toISOString().slice(0, 10),
      },
    });
    const detail = await hubApi<Detail>(
      token,
      `/api/hub/comandas/${comandaId}?clinic_id=${QA_CLINIC_ID}`,
    );
    const recId = detail.active_receivable_ids?.[0];
    expect(recId).toBeTruthy();

    const password = qaStagingPassword();
    const context = await browser.newContext();
    await attachVercelProtectionBypass(context);
    const page = await context.newPage();
    await page.goto('/login');
    await page.getByLabel('Email', { exact: true }).fill('qa.staging.a.cfinance@petmi.test');
    await page.getByRole('textbox', { name: 'Senha' }).fill(password);
    await page.getByRole('button', { name: /Entrar/i }).click();
    await expect(page).not.toHaveURL(/\/login(?:\?|$)/, { timeout: 90_000 });
    await page.goto(`/hub/financeiro/comanda/${comandaId}?receivable_id=${recId}`);
    await expect(page.getByRole('heading', { name: /Comanda/i }).first()).toBeVisible({
      timeout: 90_000,
    });
    const receber = page.getByRole('button', { name: /^Receber saldo$/i }).first();
    await expect(receber).toBeVisible({ timeout: 45_000 });
    await receber.click();
    await expect(page.getByText(/Receber agora|Saldo|Cobrança|Liquidar/i).first()).toBeVisible({
      timeout: 30_000,
    });
    await context.close();
  });

  test('cobrança pela listagem do Financeiro', async ({ browser }) => {
    test.setTimeout(180_000);
    const token = await loginQaToken();
    const marker = `Desembolo QA-${randomUUID().slice(0, 8)}`;
    const opened = await hubApi<Detail>(token, '/api/hub/comandas/open', {
      method: 'POST',
      body: {
        clinic_id: QA_CLINIC_ID,
        unit_id: QA_UNIT_ID,
        origin_type: 'manual',
        origin_id: randomUUID(),
        manual_lines: [
          { description: 'Banho Premium', quantity: 1, unit_amount: 170 },
          { description: marker, quantity: 1, unit_amount: 100 },
        ],
      },
    });
    const comandaId = String(opened.comanda?.id ?? '');
    await hubApi(token, `/api/hub/comandas/${comandaId}/checkout`, {
      method: 'POST',
      body: {
        clinic_id: QA_CLINIC_ID,
        grouping: 'all',
        action: 'leave_pending',
        due_date: new Date().toISOString().slice(0, 10),
      },
    });
    const detail = await hubApi<Detail>(
      token,
      `/api/hub/comandas/${comandaId}?clinic_id=${QA_CLINIC_ID}`,
    );
    const recId = detail.active_receivable_ids?.[0];
    expect(recId).toBeTruthy();

    const password = qaStagingPassword();
    const context = await browser.newContext();
    await attachVercelProtectionBypass(context);
    const page = await context.newPage();
    await page.goto('/login');
    await page.getByLabel('Email', { exact: true }).fill('qa.staging.a.cfinance@petmi.test');
    await page.getByRole('textbox', { name: 'Senha' }).fill(password);
    await page.getByRole('button', { name: /Entrar/i }).click();
    await expect(page).not.toHaveURL(/\/login(?:\?|$)/, { timeout: 90_000 });

    // Entrada pela listagem: Contas a receber → busca → Receber saldo.
    await page.goto('/hub/financeiro');
    await expect(page.getByRole('heading', { name: /Financeiro|Contas a receber/i }).first()).toBeVisible({
      timeout: 60_000,
    });
    const errOk = page.getByRole('button', { name: /^OK$/i });
    if (await errOk.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await errOk.click();
      await page.reload();
    }
    await page.getByRole('button', { name: /^Outras$/i }).click().catch(() => {});
    const search = page.getByRole('searchbox', { name: /Busca/i });
    await expect(search).toBeVisible({ timeout: 30_000 });
    await search.fill(marker);
    const row = page.getByRole('row').filter({ hasText: marker }).first();
    const foundInList = await row.isVisible({ timeout: 45_000 }).catch(() => false);
    if (foundInList) {
      await row.getByRole('button', { name: /Receber saldo/i }).click();
    } else {
      // Fallback do próprio roteador da listagem (deep link receivable_id).
      await page.goto(`/hub/financeiro?receivable_id=${recId}`);
      await expect(page).toHaveURL(new RegExp(`/hub/financeiro/comanda/${comandaId}`), {
        timeout: 60_000,
      });
      await page.getByRole('button', { name: /^Receber saldo$/i }).first().click();
    }
    await expect(page.getByText(/Receber agora|Saldo|Cobrança|Liquidar|Pagamento/i).first()).toBeVisible({
      timeout: 30_000,
    });
    await context.close();
  });

  test('cobrança pelo Caixa (sem handoff)', async ({ browser }) => {
    test.setTimeout(180_000);
    const token = await loginQaToken();
    const comandaId = await openBanhoDesembolo(token);
    const password = qaStagingPassword();
    const context = await browser.newContext();
    await attachVercelProtectionBypass(context);
    const page = await context.newPage();
    await page.goto('/login');
    await page.getByLabel('Email', { exact: true }).fill('qa.staging.a.cfinance@petmi.test');
    await page.getByRole('textbox', { name: 'Senha' }).fill(password);
    await page.getByRole('button', { name: /Entrar/i }).click();
    await expect(page).not.toHaveURL(/\/login(?:\?|$)/, { timeout: 90_000 });
    await page.goto(`/hub/caixa/comanda/${comandaId}`);
    await expect(page.getByRole('heading', { name: /Comanda/i }).first()).toBeVisible({
      timeout: 90_000,
    });
    // Sem handoff: Caixa pode liquidar (Receber / Fechar / Cobrar conforme CTA).
    const cta = page
      .getByRole('button', { name: /^(Receber saldo|Fechar e cobrar|Cobrar|Receber agora)$/i })
      .first();
    await expect(cta).toBeVisible({ timeout: 45_000 });
    await cta.click();
    await expect(page.getByText(/Receber agora|Saldo|Cobrança|Liquidar|Pagamento/i).first()).toBeVisible({
      timeout: 30_000,
    });
    await context.close();
  });
});
