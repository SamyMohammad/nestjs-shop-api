import { Logger } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { addToCart, checkout, gateway, seedProduct } from '../../test/shop';
import { signUp } from '../../test/users';
import { hashRequest } from './request-hash';

describe('Idempotency-Key on checkout', () => {
  let t: TestApp;
  let n = 0;
  beforeAll(async () => {
    // The gateway-failure tests log on purpose; keep the test output readable.
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    t = await createTestApp({ env: { IDEMPOTENCY_TTL_SECONDS: '60' } });
  });
  afterAll(() => t.close());

  // A buyer with `qty` of a fresh product in the cart.
  async function setup(stock = 10, qty = 1) {
    const user = await signUp(t, `buyer${++n}`);
    const product = await seedProduct(t, { sku: `IDEM-${n}`, stock });
    await addToCart(t, user, product.id, qty);
    return { user, product };
  }
  const orderCount = (userId: string) => t.prisma.order.count({ where: { userId } });

  it('400 when the header is missing or longer than 255 characters', async () => {
    const { user } = await setup();
    const missing = await request(t.http)
      .post('/orders/checkout')
      .set('Authorization', `Bearer ${user.token}`)
      .send({});
    expect(missing.status).toBe(400);
    expect((await checkout(t, user, 'k'.repeat(256))).status).toBe(400);
    expect(await orderCount(user.id)).toBe(0);
  });

  it('the same key replays the stored status and body and creates one order', async () => {
    const { user, product } = await setup(10, 2);
    const first = await checkout(t, user, 'replay-1');
    const second = await checkout(t, user, 'replay-1');

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers.location).toBe(first.headers.location);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(await orderCount(user.id)).toBe(1);
    expect((await t.prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stock).toBe(8);
  });

  it('the same key with a different body is a 422', async () => {
    const { user } = await setup();
    await checkout(t, user, 'body-1', { note: 'leave at the door' });
    const res = await checkout(t, user, 'body-1', { note: 'something else' });
    expect(res.status).toBe(422);
    expect(await orderCount(user.id)).toBe(1);
  });

  it('keys belong to a user: another user can reuse the same key', async () => {
    const a = await setup();
    const b = await setup();
    expect((await checkout(t, a.user, 'shared')).status).toBe(201);
    expect((await checkout(t, b.user, 'shared')).status).toBe(201);
  });

  it('a key that is still IN_PROGRESS answers 409 (claim inserted by hand, no timing involved)', async () => {
    const { user } = await setup();
    await t.prisma.idempotencyKey.create({
      data: {
        key: 'busy',
        userId: user.id,
        requestHash: hashRequest('POST /orders/checkout', {}),
        createdAt: t.clock.now(),
        expiresAt: new Date(t.clock.now().getTime() + 60_000),
      },
    });
    const res = await checkout(t, user, 'busy');
    expect(res.status).toBe(409);
    expect(await orderCount(user.id)).toBe(0);
  });

  it('two simultaneous requests with one key never create two orders', async () => {
    const { user } = await setup();
    const [a, b] = await Promise.all([checkout(t, user, 'race'), checkout(t, user, 'race')]);

    // Depending on who wins the claim the loser sees IN_PROGRESS (409) or the finished
    // result (a replay of the 201). Both are correct; two orders never are.
    expect([a.status, b.status].filter((s) => s === 201).length).toBeGreaterThanOrEqual(1);
    for (const r of [a, b]) expect([201, 409]).toContain(r.status);
    expect(await orderCount(user.id)).toBe(1);
  });

  it('a 4xx result is stored and replayed, even after the cause is fixed', async () => {
    const { user, product } = await setup(1, 2); // wants 2, only 1 in stock
    const first = await checkout(t, user, 'oos');
    expect(first.status).toBe(409);

    await t.prisma.product.update({ where: { id: product.id }, data: { stock: 100 } });
    const second = await checkout(t, user, 'oos');
    expect(second.status).toBe(409);
    expect(second.body).toEqual(first.body);
    expect(second.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(await orderCount(user.id)).toBe(0);
  });

  it('a 5xx releases the key, so the retry runs for real', async () => {
    const { user, product } = await setup(5, 1);
    gateway(t).failNextCreate();

    const failed = await checkout(t, user, 'flaky');
    expect(failed.status).toBe(503);
    expect(await t.prisma.idempotencyKey.count({ where: { key: 'flaky' } })).toBe(0);

    const retry = await checkout(t, user, 'flaky');
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBeUndefined();
    expect((await t.prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stock).toBe(4);
  });

  it('an expired key is treated as new', async () => {
    const { user, product } = await setup();
    const first = await checkout(t, user, 'old');
    t.clock.advance(61_000); // past the 60 s TTL; the clock moves, nothing sleeps

    await addToCart(t, user, product.id);
    const again = await checkout(t, user, 'old');
    expect(again.status).toBe(201);
    expect(again.body.id).not.toBe(first.body.id);
    expect(again.headers['idempotent-replayed']).toBeUndefined();
    expect(await orderCount(user.id)).toBe(2);
  });

  it('a crashed claim (IN_PROGRESS, past its TTL) does not block the key forever', async () => {
    const { user } = await setup();
    await t.prisma.idempotencyKey.create({
      data: {
        key: 'crashed',
        userId: user.id,
        requestHash: hashRequest('POST /orders/checkout', {}),
        createdAt: new Date(t.clock.now().getTime() - 120_000),
        expiresAt: new Date(t.clock.now().getTime() - 60_000),
      },
    });
    expect((await checkout(t, user, 'crashed')).status).toBe(201);
  });
});
