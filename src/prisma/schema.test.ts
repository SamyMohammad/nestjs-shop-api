import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { Prisma } from '../generated/prisma/client';

const product = { sku: 'SKU-1', name: 'Mug', priceCents: 1200, stock: 3 };

describe('schema constraints', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('rejects negative stock: the CHECK is in the database, not only in the code', async () => {
    // Prisma reports a CHECK violation as P2039 (generic database error); the message names the constraint.
    await expect(
      t.prisma.product.create({ data: { ...product, sku: 'NEG', stock: -1 } }),
    ).rejects.toThrow(/Product_stock_nonneg/);
  });

  it('rejects a decrement below zero (the oversell guard)', async () => {
    const p = await t.prisma.product.create({ data: { ...product, sku: 'LOW', stock: 1 } });
    await expect(
      t.prisma.product.update({ where: { id: p.id }, data: { stock: { decrement: 2 } } }),
    ).rejects.toThrow(/Product_stock_nonneg/);
    expect((await t.prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(1);
  });

  it('rejects negative price and non-positive cart quantity', async () => {
    await expect(
      t.prisma.product.create({ data: { ...product, sku: 'FREE', priceCents: -1 } }),
    ).rejects.toThrow(/Product_price_nonneg/);

    const user = await t.prisma.user.create({ data: { email: 'q@x.test', passwordHash: 'x' } });
    const cart = await t.prisma.cart.create({ data: { userId: user.id } });
    const p = await t.prisma.product.create({ data: { ...product, sku: 'Q' } });
    await expect(
      t.prisma.cartItem.create({ data: { cartId: cart.id, productId: p.id, qty: 0 } }),
    ).rejects.toThrow(/CartItem_qty_positive/);
  });

  it('has an index for loading the lines of an order (the foreign key alone creates none)', async () => {
    const client = new Client({ connectionString: inject('databaseUrl') });
    await client.connect();
    try {
      const { rows } = await client.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = $2`,
        [t.schema, 'OrderLine_orderId_idx'],
      );
      expect(rows[0]?.indexdef).toContain('("orderId")');
    } finally {
      await client.end();
    }
  });

  it('a duplicate sku fails with P2002', async () => {
    await t.prisma.product.create({ data: { ...product, sku: 'DUP' } });
    const error = await t.prisma.product
      .create({ data: { ...product, sku: 'DUP' } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((error as Prisma.PrismaClientKnownRequestError).code).toBe('P2002');
  });
});

describe('schema per test file', () => {
  it('keeps tables and rows of one schema invisible to another, and public empty', async () => {
    const a = await createTestApp();
    const b = await createTestApp();
    try {
      expect(a.schema).not.toBe(b.schema);
      await a.prisma.product.create({ data: product });
      expect(await a.prisma.product.count()).toBe(1);
      expect(await b.prisma.product.count()).toBe(0);

      // Each schema owns its own copy of every table.
      const plain = new Client({ connectionString: inject('databaseUrl') });
      await plain.connect();
      const tablesIn = async (schema: string) =>
        (
          await plain.query<{ n: string }>(
            `SELECT count(*)::text AS n FROM information_schema.tables WHERE table_schema = $1`,
            [schema],
          )
        ).rows[0]?.n;
      expect(await tablesIn(a.schema)).toBe(await tablesIn(b.schema));
      expect(Number(await tablesIn(a.schema))).toBeGreaterThan(5);

      // Nothing leaked into `public` (a client without our search_path).
      const { rows } = await plain.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
      );
      await plain.end();
      expect(rows).toEqual([]);
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });
});
