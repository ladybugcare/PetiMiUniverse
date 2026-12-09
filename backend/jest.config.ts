import type { Config } from 'jest';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { classifyTestFiles } = require('./scripts/test-runner-files.cjs') as {
  classifyTestFiles: () => { jest: string[]; vitest: string[]; node: string[] };
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const runnerFiles = classifyTestFiles();
// Arquivos de Vitest e node:test rodam nos próprios runners (npm run test:vitest / test:node).
const foreignRunnerFiles = [...runnerFiles.vitest, ...runnerFiles.node].map(
  (file) => `^${escapeRegExp(file)}$`,
);

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts', '**/*.integration.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', ...foreignRunnerFiles],
  setupFiles: ['<rootDir>/src/__tests__/setup.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/**/__tests__/**',
    '!src/server.ts',
  ],
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.test.json',
      },
    ],
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '^@petimi/fiscal-engine/nfse$': '<rootDir>/../packages/fiscal-engine/src/nfse/index.ts',
    '^@petimi/fiscal-engine/outbox$': '<rootDir>/../packages/fiscal-engine/src/outbox/index.ts',
    '^@petimi/fiscal-engine$': '<rootDir>/../packages/fiscal-engine/src/index.ts',
    '^@petimi/fiscal-contracts$': '<rootDir>/../packages/fiscal-contracts/src/index.ts',
  },
  forceExit: true,
};

export default config;
