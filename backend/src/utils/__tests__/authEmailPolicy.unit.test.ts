import { describe, expect, it, afterEach } from 'vitest';
import { shouldAutoConfirmAuthEmail } from '../authEmailPolicy.js';

describe('shouldAutoConfirmAuthEmail', () => {
  const keys = [
    'NODE_ENV',
    'RAILWAY_ENVIRONMENT_NAME',
    'HUB_WEB_URL',
    'VITE_HUB_WEB_URL',
    'FRONTEND_URL',
  ] as const;
  const snapshot: Partial<Record<(typeof keys)[number], string | undefined>> = {};

  afterEach(() => {
    for (const k of keys) {
      if (snapshot[k] === undefined) delete process.env[k];
      else process.env[k] = snapshot[k];
    }
  });

  function rememberEnv() {
    for (const k of keys) snapshot[k] = process.env[k];
  }

  it('confirma em local e hub-staging', () => {
    rememberEnv();
    process.env.NODE_ENV = 'production';
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    delete process.env.HUB_WEB_URL;
    delete process.env.VITE_HUB_WEB_URL;
    delete process.env.FRONTEND_URL;
    expect(shouldAutoConfirmAuthEmail({ hubWebUrl: 'http://localhost:5173' })).toBe(true);
    expect(shouldAutoConfirmAuthEmail({ hubWebUrl: 'https://hub-staging.petmi.app' })).toBe(true);
  });

  it('confirma quando Railway env é staging', () => {
    rememberEnv();
    process.env.NODE_ENV = 'production';
    process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
    process.env.HUB_WEB_URL = 'https://hub.petmi.app';
    delete process.env.VITE_HUB_WEB_URL;
    delete process.env.FRONTEND_URL;
    expect(shouldAutoConfirmAuthEmail()).toBe(true);
  });

  it('não confirma em produção real', () => {
    rememberEnv();
    process.env.NODE_ENV = 'production';
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    process.env.HUB_WEB_URL = 'https://hub.petmi.app';
    process.env.FRONTEND_URL = 'https://hub.petmi.app';
    delete process.env.VITE_HUB_WEB_URL;
    expect(shouldAutoConfirmAuthEmail()).toBe(false);
  });
});
