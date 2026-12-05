import type { Config } from 'jest';

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts', '**/*.integration.test.ts'],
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
