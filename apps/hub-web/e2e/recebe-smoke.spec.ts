import { expect, test } from '@playwright/test';
import { loginAs } from './helpers/auth';
import { hubCadminCredentials } from './helpers/env';

/**
 * Smoke Petmi Recebe — só UI/roteamento quando add-on não está provisionado no ambiente.
 * Cobrança real controlada fica no runbook fundador (sem sandbox InfinitePay).
 */
test.describe('Recebe smoke', () => {
  test('rota de retorno InfinitePay responde sem crash', async ({ page }) => {
    test.setTimeout(30_000);
    await page.goto(
      '/pagamentos/infinitepay/retorno?order_nsu=smoke&transaction_nsu=smoke&slug=smoke',
    );
    await expect(page.getByRole('heading', { name: /Petmi Recebe/i })).toBeVisible({
      timeout: 15_000,
    });
  });

  test('catálogo e página Petmi Recebe para CADMIN', async ({ page }) => {
    test.setTimeout(60_000);
    const creds = hubCadminCredentials();
    test.skip(!creds, 'CADMIN e2e não provisionado.');
    if (!creds) return;

    await loginAs(page, creds.email, creds.password);
    await page.goto('/hub/configuracoes-sistema');
    await expect(page.getByRole('link', { name: /Petmi Recebe/i })).toBeVisible({
      timeout: 20_000,
    });
    await page.goto('/hub/configuracoes-sistema/petmi-recebe');
    await expect(page.getByRole('heading', { name: /Petmi Recebe/i })).toBeVisible({
      timeout: 20_000,
    });
  });
});
