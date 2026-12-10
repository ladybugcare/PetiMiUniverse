import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { loadDotEnvFile } from './e2e/helpers/dotenv';

/**
 * Smoke fiscal contra Hub/API de staging (sem subir Vite local).
 *
 *   E2E_HUB_BASE_URL=https://hub-staging.petmi.app \
 *   E2E_API_URL=https://backend-staging-334260f3.up.railway.app \
 *   E2E_ALLOW_REMOTE_API=1 \
 *   npm run test:e2e -- --config=playwright.fiscal-smoke.config.ts
 *
 * Credenciais: E2E_HUB_* ou DIANA_STAGING_* (backend/.env.diana.staging.local).
 * Bypass Vercel: VERCEL_AUTOMATION_BYPASS_SECRET ou E2E_VERCEL_PROTECTION_BYPASS.
 */
const appRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(appRoot, '../..');

loadDotEnvFile(join(appRoot, '.env.staging.local'));
loadDotEnvFile(join(repoRoot, 'backend/.env.smoke.preprod.local'));
loadDotEnvFile(join(repoRoot, 'backend/.env.diana.staging.local'));
loadDotEnvFile(join(appRoot, '.env.e2e.local'));
loadDotEnvFile(join(appRoot, '.env.local'));

if (!process.env.E2E_HUB_BASE_URL) {
  process.env.E2E_HUB_BASE_URL = 'https://hub-staging.petmi.app';
}
if (!process.env.E2E_API_URL) {
  process.env.E2E_API_URL = 'https://backend-staging-334260f3.up.railway.app';
}
process.env.E2E_ALLOW_REMOTE_API = process.env.E2E_ALLOW_REMOTE_API || '1';
process.env.VITE_API_URL = process.env.E2E_API_URL;

// Preferir Diana (clínica com dados fiscais) quando E2E_HUB_* não estiver setado.
if (!process.env.E2E_HUB_EMAIL && process.env.DIANA_STAGING_EMAIL) {
  process.env.E2E_HUB_EMAIL = process.env.DIANA_STAGING_EMAIL;
}
if (!process.env.E2E_HUB_PASSWORD && process.env.DIANA_STAGING_PASSWORD) {
  process.env.E2E_HUB_PASSWORD = process.env.DIANA_STAGING_PASSWORD;
}

const hubBaseUrl = process.env.E2E_HUB_BASE_URL;

export default defineConfig({
  testDir: './e2e',
  testMatch: /fiscal-smoke\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['json', { outputFile: '/tmp/fiscal_smoke_playwright.json' }],
    ['html', { open: 'never', outputFolder: '/tmp/fiscal_smoke_playwright-report' }],
  ],
  timeout: 120_000,
  expect: { timeout: 30_000 },
  use: {
    baseURL: hubBaseUrl,
    locale: 'pt-BR',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'fiscal-smoke', use: { ...devices['Desktop Chrome'] } }],
});
