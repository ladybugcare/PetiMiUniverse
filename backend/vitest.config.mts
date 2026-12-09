import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';

const require = createRequire(import.meta.url);
const { classifyTestFiles } = require('./scripts/test-runner-files.cjs') as {
  classifyTestFiles: () => { jest: string[]; vitest: string[]; node: string[] };
};

export default defineConfig({
  test: {
    environment: 'node',
    include: classifyTestFiles().vitest,
    setupFiles: ['./src/__tests__/setup.ts'],
  },
});
