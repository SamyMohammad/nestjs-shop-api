import { Logger } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { addToCart, checkout, gateway, seedProduct } from '../../test/shop';
import { bearer, signUp, type TestUser } from '../../test/users';

describe('orders', () => {
  let t: TestApp;
  let n = 0;
  beforeAll(async () => {
    // The gateway-failure tests log on purpose; keep the test output readable.
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    t = await createTestApp();
  });
  afterAll(() => t.close());

  // A fresh user per test keeps carts and orders from overlapping.
  const newUser = () => signUp(t, `user${++n}`);
  const stockOf = async (id: string) =>
    (await t.prisma.product.findUniqueOrThrow({ where: { id } })).stock;

  describe('checkout', () => {
    it('creates a pending order, reserves stock, empties the cart, starts a payment', async () => {
      const user = await newUser();
      const mug = await seedProduct(t, { sku: 'CO-MUG', priceCents: 1250, stock: 10 });
      await addToCart(t, user, mug.id, 3);

      const res = await checkout(t, user);
      expect(res.status).toBe(201);
      expect(res.headers.location).toBe(`/orders/${res.body.id}`);
      expect(res.body).toMatchObject({
        status: 'PENDING_PAYMENT',
        totalCents: 3750,
        currency: 'USD',
        paymentRef: `pi_${res.body.id}`,
        clientSecret: `pi_${res.body.id}_secret`,
        expiresAt: new Date(
          t.clock.now().getTime() + t.config.orderTtlSeconds * 1000,
        ).toISOString(),
      });
      expect(res.body.lines).toEqual([
        expect.objectContaining({
          sku: 'CO-MUG',
          qty: 3,
          unitPriceCents: 1250,
          lineTotalCents: 3750,
        }),
      ]);
      expect(await stockOf(mug.id)).toBe(7);
      expect((await request(t.http).get('/cart').set(bearer(user))).body.items).toEqual([]);
      expect(await gateway(t).getPayment(res.body.paymentRef)).toEqual({
        status: 'requires_payment_method',
      });
    });

    it('freezes the price: changing the product later does not change the order', async () => {
      const user = await newUser();
      const p = await seedProduct(t, { sku: 'SNAP', priceCents: 1000 });
      await addToCart(t, user, p.id, 2);
      const order = (await checkout(t, user)).body;

      await t.prisma.product.update({
        where: { id: p.id },
        data: { priceCents: 9999, name: 'Renamed' },
      });
      const again = await request(t.http).get(`/orders/${order.id}`).set(bearer(user));
      expect(again.body.totalCents).toBe(2000);
      expect(again.body.lines[0]).toMatchObject({
        sku: 'SNAP',
        name: 'SNAP',
        unitPriceCents: 1000,
      });
    });

    it('422 for an empty cart', async () => {
      const res = await checkout(t, await newUser());
      expect(res.status).toBe(422);
      expect(res.body.detail).toBe('Cart is empty');
    });

    it('401 without a token', async () => {
      const res = await request(t.http).post('/orders/checkout').set('Idempotency-Key', 'k');
      expect(res.status).toBe(401);
    });

    it('out of stock rolls back the whole order: no partial decrement, cart kept', async () => {
      const user = await newUser();
      // Ids chosen so "a" is reserved before "b" fails: the rollback has something to undo.
      const a = await seedProduct(t, { id: 'oos-a', sku: 'OOS-A', stock: 5 });
      const b = await seedProduct(t, { id: 'oos-b', sku: 'OOS-B', stock: 1 });
      await addToCart(t, user, a.id, 2);
      await addToCart(t, user, b.id, 2);

      const res = await checkout(t, user);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ sku: 'OOS-B' });
      expect(await stockOf(a.id)).toBe(5);
      expect(await stockOf(b.id)).toBe(1);
      expect(await t.prisma.order.count({ where: { userId: user.id } })).toBe(0);
      expect((await request(t.http).get('/cart').set(bearer(user))).body.items).toHaveLength(2);
    });

    it('10 parallel checkouts for 5 units: exactly 5 succeed, stock ends at 0, never negative', async () => {
      const last = await seedProduct(t, { sku: 'LAST-5', stock: 5 });
      const buyers = await Promise.all(
        Array.from({ length: 10 }, (_, i) => signUp(t, `racer${i}`)),
      );
      for (const buyer of buyers) await addToCart(t, buyer, last.id, 1);

      const results = await Promise.all(buyers.map((buyer) => checkout(t, buyer)));
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([...Array(5).fill(201), ...Array(5).fill(409)]);
      expect(await stockOf(last.id)).toBe(0);
      expect(
        await t.prisma.order.count({ where: { lines: { some: { productId: last.id } } } }),
      ).toBe(5);
    });

    it('gateway down: 503, stock and cart are given back, the order is cancelled', async () => {
      const user = await newUser();
      const p = await seedProduct(t, { sku: 'GW-DOWN', stock: 4 });
      await addToCart(t, user, p.id, 2);
      gateway(t).failNextCreate();

      const res = await checkout(t, user);
      expect(res.status).toBe(503);
      expect(await stockOf(p.id)).toBe(4);
      const order = await t.prisma.order.findFirstOrThrow({ where: { userId: user.id } });
      expect(order.status).toBe('CANCELLED');
      const cart = await request(t.http).get('/cart').set(bearer(user));
      expect(cart.body.items).toEqual([expect.objectContaining({ sku: 'GW-DOWN', qty: 2 })]);
    });
  });

  describe('reading orders (BOLA)', () => {
    it('lists only my orders, newest first', async () => {
      const [me, other] = [await newUser(), await newUser()];
      const p = await seedProduct(t, { sku: 'LIST', stock: 10 });
      await addToCart(t, me, p.id);
      const first = (await checkout(t, me)).body;
      t.clock.advance(1000);
      await addToCart(t, me, p.id);
      const second = (await checkout(t, me)).body;
      await addToCart(t, other, p.id);
      await checkout(t, other);

      const res = await request(t.http).get('/orders').set(bearer(me));
      expect(res.body.map((o: { id: string }) => o.id)).toEqual([second.id, first.id]);
    });

    it("someone else's order is a 404 (not 403); the owner and an admin can read it", async () => {
      const [owner, stranger] = [await newUser(), await newUser()];
      const admin = await signUp(t, `admin${++n}`, 'ADMIN');
      const p = await seedProduct(t, { sku: 'BOLA', stock: 10 });
      await addToCart(t, owner, p.id);
      const order = (await checkout(t, owner)).body;
      const read = (u: TestUser) => request(t.http).get(`/orders/${order.id}`).set(bearer(u));

      expect((await read(owner)).status).toBe(200);
      expect((await read(admin)).status).toBe(200);
      expect((await read(stranger)).status).toBe(404);
      expect((await request(t.http).get('/orders/unknown').set(bearer(owner))).status).toBe(404);
      expect((await request(t.http).get(`/orders/${order.id}`)).status).toBe(401);
    });
  });

  describe('cancel', () => {
    it('cancels a pending order and puts the stock back', async () => {
      const user = await newUser();
      const p = await seedProduct(t, { sku: 'CANCEL', stock: 5 });
      await addToCart(t, user, p.id, 2);
      const order = (await checkout(t, user)).body;
      expect(await stockOf(p.id)).toBe(3);

      const res = await request(t.http).post(`/orders/${order.id}/cancel`).set(bearer(user));
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('CANCELLED');
      expect(await stockOf(p.id)).toBe(5);
    });

    it('cancelling twice is a 409 and does not restock twice', async () => {
      const user = await newUser();
      const p = await seedProduct(t, { sku: 'CANCEL2', stock: 5 });
      await addToCart(t, user, p.id, 2);
      const order = (await checkout(t, user)).body;
      const cancel = () => request(t.http).post(`/orders/${order.id}/cancel`).set(bearer(user));

      expect((await cancel()).status).toBe(200);
      expect((await cancel()).status).toBe(409);
      expect(await stockOf(p.id)).toBe(5);
    });

    it('a paid order cannot be cancelled (409); a stranger gets 404', async () => {
      const [owner, stranger] = [await newUser(), await newUser()];
      const p = await seedProduct(t, { sku: 'CANCEL3', stock: 5 });
      await addToCart(t, owner, p.id);
      const order = (await checkout(t, owner)).body;
      await t.prisma.order.update({ where: { id: order.id }, data: { status: 'PAID' } });

      const cancel = (u: TestUser) =>
        request(t.http).post(`/orders/${order.id}/cancel`).set(bearer(u));
      expect((await cancel(stranger)).status).toBe(404);
      expect((await cancel(owner)).status).toBe(409);
    });
  });
});
