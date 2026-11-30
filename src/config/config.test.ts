import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const base = {
  DATABASE_URL: 'postgres://app:app@localhost:5435/app',
  JWT_SECRET: 'dev-only-jwt-secret-at-least-32-characters',
  WEBHOOK_SECRET: 'dev-only-webhook-secret',
};

describe('operational config', () => {
  it('has safe defaults: info logs, no metrics server, sha "dev", one run per minute', () => {
    expect(loadConfig(base)).toMatchObject({
      logLevel: 'info',
      metricsPort: undefined,
      gitSha: 'dev',
      reconciliationIntervalMs: 60_000,
    });
  });

  it('treats an empty string as unset (compose and CI pass empty variables)', () => {
    const config = loadConfig({
      ...base,
      LOG_LEVEL: '',
      METRICS_PORT: '',
      GIT_SHA: '',
      RECONCILIATION_INTERVAL_MS: '',
    });
    expect(config).toMatchObject({
      logLevel: 'info',
      metricsPort: undefined,
      gitSha: 'dev',
      reconciliationIntervalMs: 60_000,
    });
  });

  it('reads the values', () => {
    const config = loadConfig({
      ...base,
      LOG_LEVEL: 'debug',
      METRICS_PORT: '9464',
      GIT_SHA: 'abc123',
      RECONCILIATION_INTERVAL_MS: '5000',
    });
    expect(config).toMatchObject({
      logLevel: 'debug',
      metricsPort: 9464,
      gitSha: 'abc123',
      reconciliationIntervalMs: 5000,
    });
  });

  it('knows whether it runs on Vercel, and has no cron secret by default', () => {
    expect(loadConfig(base)).toMatchObject({ onVercel: false, cronSecret: undefined });
    expect(loadConfig({ ...base, VERCEL: '', CRON_SECRET: '' })).toMatchObject({
      onVercel: false,
      cronSecret: undefined,
    });
    const secret = 'dev-only-16chars';
    expect(loadConfig({ ...base, VERCEL: '1', CRON_SECRET: secret })).toMatchObject({
      onVercel: true,
      cronSecret: secret,
    });
  });

  it.each([
    ['GIT_SHA', { GIT_SHA: 'from-build', VERCEL_GIT_COMMIT_SHA: 'from-vercel' }, 'from-build'],
    ['the Vercel commit', { VERCEL_GIT_COMMIT_SHA: 'from-vercel' }, 'from-vercel'],
    ['it over an empty GIT_SHA', { GIT_SHA: '', VERCEL_GIT_COMMIT_SHA: 'abc' }, 'abc'],
    ['"dev" when both are empty', { GIT_SHA: '', VERCEL_GIT_COMMIT_SHA: '' }, 'dev'],
  ])('takes the version from %s', (_name, env, sha) => {
    expect(loadConfig({ ...base, ...env }).gitSha).toBe(sha);
  });

  it.each([
    ['CRON_SECRET', 'fifteen-chars-x'],
    ['LOG_LEVEL', 'loud'],
    ['METRICS_PORT', '70000'],
    ['METRICS_PORT', 'abc'],
    ['RECONCILIATION_INTERVAL_MS', '0'],
    // A longer delay overflows the Node timer, which then fires every millisecond.
    ['RECONCILIATION_INTERVAL_MS', '2147483648'],
  ])('rejects %s=%s at startup', (name, value) => {
    expect(() => loadConfig({ ...base, [name]: value })).toThrow(name);
  });
});
