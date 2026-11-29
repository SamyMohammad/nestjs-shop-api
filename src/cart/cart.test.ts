import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { bearer, signUp, type TestUser } from '../../test/users';

describe('cart', () => {
  let t: TestApp;
  let alice: TestUser;
  let bob: TestUser;
  let mug: { id: string };
  let book: { id: string };
  beforeAll(async () => {
    t = await createTestApp();
    alice = await signUp(t, 'alice');
    bob = await signUp(t, 'bob');
    mug = await t.prisma.product.create({
      data: { sku: 'MUG', name: 'Mug', priceCents: 1250, stock: 50 },
    });
    book = await t.prisma.product.create({
      data: { sku: 'BOOK', name: 'Book', priceCents: 3000, stock: 50 },
    });
  });
  afterAll(() => t.close());

  const add = (u: TestUser, productId: string, qty: unknown) =>
    request(t.http).post('/cart/items').set(bearer(u)).send({ productId, qty });
  const get = (u: TestUser) => request(t.http).get('/cart').set(bearer(u));

  it('401 without a token', async () => {
    expect((await request(t.http).get('/cart')).status).toBe(401);
  });

  it('an empty cart has no items and a zero total', async () => {
    const res = await get(await signUp(t, 'empty'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], totalCents: 0, currency: null });
  });

  it('computes line totals and the cart total in cents', async () => {
    const carol = await signUp(t, 'carol');
    await add(carol, mug.id, 2);
    const res = await add(carol, book.id, 1);
    expect(res.status).toBe(201);
    expect(res.body.totalCents).toBe(2 * 1250 + 3000);
    expect(res.body.currency).toBe('USD');
    expect(res.body.items).toEqual([
      expect.objectContaining({ sku: 'BOOK', qty: 1, unitPriceCents: 3000, lineTotalCents: 3000 }),
      expect.objectContaining({ sku: 'MUG', qty: 2, unitPriceCents: 1250, lineTotalCents: 2500 }),
    ]);
    expect((await get(carol)).body.totalCents).toBe(5500);
  });

  it('adding the same product again increases its quantity', async () => {
    const dave = await signUp(t, 'dave');
    await add(dave, mug.id, 1);
    const res = await add(dave, mug.id, 2);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].qty).toBe(3);
  });

  it('every user has their own cart', async () => {
    await add(alice, mug.id, 1);
    expect((await get(bob)).body.items).toEqual([]);
  });

  describe('quantity validation: 422 (same convention as P1)', () => {
    it.each([0, -1, 1.5, '2', null, 101])('rejects qty %j', async (qty) => {
      const res = await add(alice, mug.id, qty);
      expect(res.status).toBe(422);
      expect(res.body.errors[0].field).toBe('qty');
    });

    it('rejects a bad qty on PATCH too', async () => {
      await add(alice, mug.id, 1);
      const res = await request(t.http)
        .patch(`/cart/items/${mug.id}`)
        .set(bearer(alice))
        .send({ qty: 0 });
      expect(res.status).toBe(422);
    });
  });

  it('404 for an unknown or inactive product', async () => {
    expect((await add(alice, 'missing', 1)).status).toBe(404);
    const off = await t.prisma.product.create({
      data: { sku: 'OFF', name: 'Off', priceCents: 1, active: false },
    });
    expect((await add(alice, off.id, 1)).status).toBe(404);
  });

  it('409 when the cart already holds another currency (one currency per cart)', async () => {
    const erin = await signUp(t, 'erin');
    const euro = await t.prisma.product.create({
      data: { sku: 'EUR', name: 'Euro', priceCents: 100, currency: 'EUR' },
    });
    await add(erin, mug.id, 1);
    expect((await add(erin, euro.id, 1)).status).toBe(409);
  });

  it('PATCH sets the quantity (404 if the item is not in the cart)', async () => {
    const frank = await signUp(t, 'frank');
    await add(frank, mug.id, 1);
    const res = await request(t.http)
      .patch(`/cart/items/${mug.id}`)
      .set(bearer(frank))
      .send({ qty: 5 });
    expect(res.status).toBe(200);
    expect(res.body.totalCents).toBe(5 * 1250);

    const missing = await request(t.http)
      .patch(`/cart/items/${book.id}`)
      .set(bearer(frank))
      .send({ qty: 1 });
    expect(missing.status).toBe(404);
  });

  it('DELETE removes the item, and removing it again is still 204', async () => {
    const gina = await signUp(t, 'gina');
    await add(gina, mug.id, 1);
    const del = () => request(t.http).delete(`/cart/items/${mug.id}`).set(bearer(gina));
    expect((await del()).status).toBe(204);
    expect((await del()).status).toBe(204);
    expect((await get(gina)).body.items).toEqual([]);
  });
});

describe('cart with the percent-off strategy', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ env: { PRICING: 'percent-off', PERCENT_OFF: '20' } });
  });
  afterAll(() => t.close());

  it('prices lines with the strategy chosen by config', async () => {
    const user = await signUp(t, 'shopper');
    const p = await t.prisma.product.create({
      data: { sku: 'P', name: 'P', priceCents: 1000, stock: 5 },
    });
    const res = await request(t.http)
      .post('/cart/items')
      .set(bearer(user))
      .send({ productId: p.id, qty: 3 });
    expect(res.body.items[0]).toMatchObject({ unitPriceCents: 800, lineTotalCents: 2400 });
    expect(res.body.totalCents).toBe(2400);
  });
});
