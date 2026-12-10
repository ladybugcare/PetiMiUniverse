import { expect, test } from '@playwright/test';
import { loginAs } from './helpers/auth';
import { hubCadminCredentials } from './helpers/env';
import { attachVercelProtectionBypass } from './helpers/etapaA/vercelProtection';

/**
 * Smoke E2E fiscal em staging — leitura + navegação (sem emissão live).
 * Cobre os itens 1–2 e parte do 8/10 da lista de reteste do handoff Grok.
 */
test.describe('Fiscal smoke staging', () => {
  test.beforeEach(async ({ context, page }) => {
    await attachVercelProtectionBypass(context);
    // Share link da Vercel (não desliga proteção). Preferir também VERCEL_AUTOMATION_BYPASS_SECRET.
    const share = (process.env.E2E_VERCEL_SHARE_URL || '').trim();
    if (share) {
      await page.goto(share);
      await page.waitForLoadState('domcontentloaded');
    }
  });

  test('visão geral, documentos com valor e perfis saem de Carregando', async ({ page }) => {
    test.setTimeout(120_000);
    const creds = hubCadminCredentials();
    test.skip(!creds, 'Defina E2E_HUB_EMAIL/PASSWORD ou DIANA_STAGING_* para CADMIN allowlisted.');
    if (!creds) return;

    await loginAs(page, creds.email, creds.password);

    // --- Visão geral ---
    await page.goto('/hub/fiscal');
    await expect(page).toHaveURL(/\/hub\/fiscal(?:\/)?(?:\?|$)/, { timeout: 30_000 });
    await expect(page.getByText('Carregando visão geral fiscal…')).toBeHidden({ timeout: 45_000 });
    await expect(page.getByText(/Homologação/i).first()).toBeVisible({ timeout: 20_000 });
    // Sem linguagem de trava quebrada na landing (módulo abriu).
    await expect(page.getByText(/FISCAL_MODULE_DISABLED/i)).toHaveCount(0);

    // --- Documentos: valores ≠ "—" e rejeitados não como "pronto para transmissão" ---
    await page.goto('/hub/fiscal/documentos');
    await expect(page).toHaveURL(/\/hub\/fiscal\/documentos/, { timeout: 20_000 });
    await expect(page.getByText('Carregando documentos…')).toBeHidden({ timeout: 45_000 });

    const moneyCells = page.locator('.hub-servicos__td-money');
    const moneyCount = await moneyCells.count();
    expect(moneyCount, 'lista de documentos deveria mostrar coluna de valor').toBeGreaterThan(0);

    let nonDash = 0;
    for (let i = 0; i < moneyCount; i += 1) {
      const txt = ((await moneyCells.nth(i).innerText()) || '').trim();
      if (txt && txt !== '—') nonDash += 1;
    }
    expect(nonDash, 'ao menos um documento deve exibir valor monetário').toBeGreaterThan(0);

    const pageText = await page.locator('main').innerText();
    expect(pageText).not.toMatch(/Documento montado e pronto para transmissão/i);
    // Status de exibição pós-206 para prepared+outbox failed
    const hasReconcileHint =
      /Rejeitada \(pendente de conciliação\)/i.test(pageText) ||
      /Rejeitada/i.test(pageText) ||
      /Autorizada/i.test(pageText);
    expect(hasReconcileHint, 'lista deve mostrar status legível (autorizada/rejeitada/…)').toBeTruthy();

    // --- Perfis e vínculos ---
    await page.goto('/hub/fiscal/perfis');
    await expect(page).toHaveURL(/\/hub\/fiscal\/perfis/, { timeout: 20_000 });
    await expect(page.getByText('Carregando perfis e vínculos…')).toBeHidden({ timeout: 60_000 });
    await expect(page.getByText(/perfil|vínculo|catálogo/i).first()).toBeVisible({ timeout: 15_000 });

    // --- Cobertura em configurações ---
    await page.goto('/hub/fiscal/configuracoes');
    await expect(page).toHaveURL(/\/hub\/fiscal\/configuracoes/, { timeout: 20_000 });
    await expect(page.getByText('Carregando cobertura…')).toBeHidden({ timeout: 60_000 });
  });

  test('API staging /health/version alinhada e status fiscal exige auth', async ({ request }) => {
    const api = (process.env.E2E_API_URL || 'https://backend-staging-334260f3.up.railway.app').replace(
      /\/$/,
      '',
    );
    const live = await request.get(`${api}/health/live`);
    expect(live.ok()).toBeTruthy();

    const version = await request.get(`${api}/health/version`);
    expect(version.ok()).toBeTruthy();
    const body = (await version.json()) as {
      commitHash?: string;
      deployment_env?: string;
      fiscal?: { tp_amb_allowed?: number; module_gate?: string };
    };
    expect(body.commitHash, 'commitHash ausente').toBeTruthy();
    expect(body.deployment_env).toBe('staging');
    expect(body.fiscal?.tp_amb_allowed).toBe(2);
    expect(body.fiscal?.module_gate).toBe('allowlist_only');

    const status = await request.get(`${api}/api/hub/fiscal/status`);
    expect(status.status()).toBe(401);
  });
});
