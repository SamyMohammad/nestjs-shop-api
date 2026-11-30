import { attachDatabasePool } from '@vercel/functions';
import { Client, Pool } from 'pg';
import { beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createTestApp } from '../../test/helpers';

// The real function, watched: it also has to accept the pool it is given.
vi.mock('@vercel/functions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vercel/functions')>();
  return { ...actual, attachDatabasePool: vi.fn(actual.attachDatabasePool) };
});

const attach = vi.mocked(attachDatabasePool);
const product = { sku: 'POOL-1', name: 'Mug', priceCents: 1200, stock: 3 };

describe('database pool', () => {
  // A block body: a function returned from beforeEach would be run as its cleanup.
  beforeEach(() => {
    attach.mockClear();
  });

  it.each<Record<string, string>>([{}, { VERCEL: '' }])(
    'is left to the Prisma adapter off Vercel (%o)',
    async (env) => {
      const t = await createTestApp({ env });
      try {
        expect(await t.prisma.product.count()).toBe(0);
        expect(attach).not.toHaveBeenCalled();
      } finally {
        await t.close();
      }
    },
  );

  it('is attached to the function instance on Vercel, and closed with the app', async () => {
    const t = await createTestApp({ env: { VERCEL: '1', DB_POOL_MAX: '7' } });
    let pool: Pool | undefined;
    try {
      expect(attach).toHaveBeenCalledTimes(1);
      pool = attach.mock.calls[0]?.[0] as Pool;
      expect(pool).toBeInstanceOf(Pool);
      expect(pool.options).toMatchObject({
        connectionString: t.config.databaseUrl,
        max: 7,
        idleTimeoutMillis: 5000,
      });

      // Prisma uses this very pool, still in the schema of this test file.
      await t.prisma.product.create({ data: product });
      expect(pool.totalCount).toBeGreaterThan(0);
      const client = new Client({ connectionString: inject('databaseUrl') });
      await client.connect();
      const { rows } = await client.query(`SELECT sku FROM "${t.schema}"."Product"`);
      await client.end();
      expect(rows).toEqual([{ sku: 'POOL-1' }]);
      // An interactive transaction checks a client out of the pool.
      expect(await t.prisma.$transaction((tx) => tx.product.count())).toBe(1);
    } finally {
      await t.close();
    }
    expect(pool.ended).toBe(true);
  });
});
