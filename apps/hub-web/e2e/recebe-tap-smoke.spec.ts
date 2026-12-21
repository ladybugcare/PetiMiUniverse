import { expect, test, type Page } from '@playwright/test';

/**
 * Smoke InfiniteTap com respostas simuladas.
 * Não cria cobrança real e não chama a InfinitePay.
 */

const HANDOFF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TOKEN = 'token-e2e-infinitetap-0123456789abcdef';

async function mockPublicTap(page: Page, opts?: { returnStatus?: number }) {
  const calls = { preview: 0, claim: 0, returns: 0 };
  await page.route('**/api/public/recebe/tap/handoffs/preview', async (route) => {
    calls.preview += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        handoff_id: HANDOFF,
        status: 'pending',
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        amount_cents: 100,
        payment_method: 'credit',
        installments: 1,
        expired: false,
        intent_open: true,
      }),
    });
  });
  await page.route('**/api/public/recebe/tap/handoffs/claim', async (route) => {
    calls.claim += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        handoff_id: HANDOFF,
        status: 'claimed',
        amount_cents: 100,
        payment_method: 'credit',
        installments: 1,
        deeplink: 'infinitepaydash://infinitetap-app?amount=100&payment_method=credit',
        recovered: false,
      }),
    });
  });
  await page.route('**/api/public/recebe/tap/handoffs/return', async (route) => {
    calls.returns += 1;
    // O React.StrictMode pode enviar o retorno duas vezes ao abrir a página.
    const fail = opts?.returnStatus && opts.returnStatus >= 400 && calls.returns <= 2;
    await route.fulfill({
      status: fail ? opts!.returnStatus! : 200,
      contentType: 'application/json',
      body: JSON.stringify(
        fail
          ? { error: 'Falha simulada' }
          : { persisted: true, allocated: false, idempotent: calls.returns > 1, conflict: false },
      ),
    });
  });
  await page.route('infinitepaydash://**', (route) => route.abort());
  return calls;
}

test.describe('InfiniteTap smoke', () => {
  test('página do QR abre sem login e não consome o token antes do botão', async ({ page }) => {
    const calls = await mockPublicTap(page);
    await page.goto(`/hub/recebe/tap/${TOKEN}`);
    await expect(page.getByRole('heading', { name: /aproximação/i })).toBeVisible();
    await expect(page).not.toHaveURL(/login/);
    await expect(page.getByRole('button', { name: 'Abrir InfinitePay' })).toBeVisible();
    await expect(page.getByText('R$ 1,00')).toBeVisible();
    expect(calls.preview).toBeGreaterThan(0);
    expect(calls.claim).toBe(0);

    await page.getByRole('button', { name: 'Abrir InfinitePay' }).click();
    await expect.poll(() => calls.claim).toBe(1);
  });

  test('retorno sem login confirma a gravação e permite nova tentativa após falha', async ({ page }) => {
    const calls = await mockPublicTap(page, { returnStatus: 500 });
    await page.goto(
      `/hub/recebe/tap/retorno?handoff=${HANDOFF}&rt=credencial-e2e&nsu=NSU-E2E&aut=AUT-E2E`,
    );
    await expect(page).not.toHaveURL(/login/);
    await expect(page.getByText('NSU: NSU-E2E')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tentar enviar novamente' })).toBeVisible();
    await expect(page.getByText('Retorno registrado.')).toHaveCount(0);

    await page.getByRole('button', { name: 'Tentar enviar novamente' }).click();
    await expect(page.getByText(/Retorno registrado/)).toBeVisible();
    expect(calls.returns).toBeGreaterThanOrEqual(3);
  });

  test('retorno sem identificação da cobrança não informa sucesso', async ({ page }) => {
    await mockPublicTap(page);
    await page.goto('/hub/recebe/tap/retorno?nsu=NSU-SEM-HANDOFF');
    await expect(page.getByText(/Não foi possível identificar a cobrança/)).toBeVisible();
    await expect(page.getByText(/Retorno registrado/)).toHaveCount(0);
  });
});
