import { defineConfig } from '@playwright/test';

/** Config local para o smoke settle. Não entra nos gates etapa-a/b. */
export default defineConfig({
  testDir: './e2e',
  testMatch: /comanda-settle\.spec\.ts/,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
});
