import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.E2E_HUB_BASE_URL || 'http://localhost:3002';

if (/hub\.petmi\.app|api\.petmi\.app/i.test(baseURL)) {
  throw new Error('O smoke do InfiniteTap não pode apontar para produção.');
}

export default defineConfig({
  testDir: './e2e',
  testMatch: /recebe-(tap-smoke|tap-cashier|smoke|unified-checkout)\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  timeout: 45_000,
  use: {
    baseURL,
    locale: 'pt-BR',
    ...devices['Desktop Chrome'],
  },
  webServer: {
    command: 'npm run dev',
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
