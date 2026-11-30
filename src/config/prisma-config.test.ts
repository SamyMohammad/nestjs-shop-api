import { afterEach, describe, expect, it, vi } from 'vitest';

const LOCAL = 'postgres://app:app@localhost:5439/app';
const DIRECT = 'postgres://app:app@direct.test:5432/app';
const POOLED = 'postgres://app:app@pooled.test:5432/app';

// The URL the Prisma CLI (migrate, diff) connects to, for a given environment.
async function cliUrl(env: { DIRECT_URL?: string; DATABASE_URL?: string }) {
  vi.stubEnv('DIRECT_URL', env.DIRECT_URL);
  vi.stubEnv('DATABASE_URL', env.DATABASE_URL);
  vi.resetModules();
  // This test runs as ESM, where the default export is the config itself. TypeScript reads the
  // file as CommonJS, hence the cast.
  const loaded: unknown = await import('../../prisma.config.js');
  const { default: config } = loaded as { default: { datasource?: { url?: string } } };
  return config.datasource?.url;
}

describe('the database URL of the Prisma CLI', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('prefers DIRECT_URL: migrations must not go through a connection pooler', async () => {
    expect(await cliUrl({ DIRECT_URL: DIRECT, DATABASE_URL: POOLED })).toBe(DIRECT);
  });

  it('falls back to DATABASE_URL', async () => {
    expect(await cliUrl({ DATABASE_URL: POOLED })).toBe(POOLED);
  });

  it('falls back to the local compose database, so `generate` needs no environment', async () => {
    expect(await cliUrl({})).toBe(LOCAL);
  });

  it('treats an empty string as unset', async () => {
    expect(await cliUrl({ DIRECT_URL: '', DATABASE_URL: POOLED })).toBe(POOLED);
    expect(await cliUrl({ DIRECT_URL: '', DATABASE_URL: '' })).toBe(LOCAL);
  });
});
