import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { loadDotEnvFile } from './e2e/helpers/dotenv';

const appRoot = dirname(fileURLToPath(import.meta.url));
loadDotEnvFile(join(appRoot, '.env.staging.local'));
loadDotEnvFile(join(appRoot, '.env.local'));
loadDotEnvFile(join(appRoot, '../../backend/.env.smoke.preprod.local'));

const hubBaseUrl = process.env.E2E_HUB_BASE_URL || 'http://localhost:3002';
const isRemoteHub = /^https?:\/\//i.test(hubBaseUrl) && !/localhost|127\.0\.0\.1/i.test(hubBaseUrl);

/** Smoke settle (API + UI). Não entra nos gates etapa-a/b. */
export default defineConfig({
  testDir: './e2e',
  testMatch: /comanda-settle\.spec\.ts/,
  timeout: 240_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: hubBaseUrl,
    locale: 'pt-BR',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'settle', use: { ...devices['Desktop Chrome'] } }],
  ...(isRemoteHub
    ? {}
    : {
        webServer: {
          command: 'npm run dev',
          url: hubBaseUrl,
          reuseExistingServer: true,
          timeout: 180_000,
          env: {
            ...process.env,
            VITE_API_URL:
              process.env.E2E_API_URL ||
              process.env.VITE_API_URL ||
              'https://backend-staging-334260f3.up.railway.app',
          },
        },
      }),
});
