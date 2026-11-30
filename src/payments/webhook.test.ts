import { Logger } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { addToCart, checkout, seedProduct } from '../../test/shop';
import { signUp } from '../../test/users';
import { signPayload } from './webhook-signature';

describe('POST /webhooks/payments', () => {
  let t: TestApp;
  let n = 0;
  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    t = await createTestApp();
  });
  afterAll(() => t.close());

  const nowSec = () => Math.floor(t.clock.now().getTime() / 1000);
  const secret = () => t.config.webhook.secret;

  // A pending order for 2 units of a product that has 5 in stock (so 3 left after checkout).
  async function pendingOrder() {
    const user = await signUp(t, `payer${++n}`);
    const product = await seedProduct(t, { sku: `WH-${n}`, stock: 5 });
    await addToCart(t, user, product.id, 2);
    const res = await checkout(t, user);
    return { orderId: res.body.id as string, paymentRef: res.body.paymentRef as string, product };
  }
  const event = (id: string, type: string, paymentRef: string) =>
    JSON.stringify({ id, type, data: { paymentRef } });

  // Sends `raw` exactly as given, signed the way the provider would.
  const send = (raw: string, header = signPayload(raw, secret(), nowSec())) =>
    request(t.http)
      .post('/webhooks/payments')
      .set('content-type', 'application/json')
      .set('Stripe-Signature', header)
      .send(raw);

  const orderOf = (id: string) => t.prisma.order.findUniqueOrThrow({ where: { id } });
  const stockOf = async (id: string) =>
    (await t.prisma.product.findUniqueOrThrow({ where: { id } })).stock;

  describe('signature', () => {
    it('400 without the header and with garbage in it', async () => {
      const { paymentRef } = await pendingOrder();
      const raw = event('evt_nohdr', 'payment.succeeded', paymentRef);
      const bare = await request(t.http)
        .post('/webhooks/payments')
        .set('content-type', 'application/json')
        .send(raw);
      expect(bare.status).toBe(400);
      expect((await send(raw, 'nonsense')).status).toBe(400);
    });

    it('400 for a bad signature (wrong secret), and nothing changes', async () => {
      const { orderId, paymentRef } = await pendingOrder();
      const raw = event('evt_badsig', 'payment.succeeded', paymentRef);
      const res = await send(raw, signPayload(raw, 'dev-only-not-the-secret', nowSec()));
      expect(res.status).toBe(400);
      expect((await orderOf(orderId)).status).toBe('PENDING_PAYMENT');
      expect(await t.prisma.webhookEvent.count({ where: { providerEventId: 'evt_badsig' } })).toBe(
        0,
      );
    });

    it('400 for a stale timestamp (fake clock), while one inside the tolerance passes', async () => {
      const { paymentRef } = await pendingOrder();
      const raw = event('evt_stale', 'payment.succeeded', paymentRef);
      const tolerance = t.config.webhook.toleranceSeconds;

      const stale = await send(raw, signPayload(raw, secret(), nowSec() - tolerance - 1));
      expect(stale.status).toBe(400);
      expect(stale.body.detail).toMatch(/stale/);

      const fresh = await send(raw, signPayload(raw, secret(), nowSec() - tolerance));
      expect(fresh.status).toBe(200);
    });

    it('400 when the body was re-serialised after signing (whitespace changed)', async () => {
      const { orderId, paymentRef } = await pendingOrder();
      const raw = event('evt_reparsed', 'payment.succeeded', paymentRef);
      const header = signPayload(raw, secret(), nowSec());
      const reparsed = JSON.stringify(JSON.parse(raw), null, 2); // same JSON, different bytes

      expect((await send(reparsed, header)).status).toBe(400);
      expect((await orderOf(orderId)).status).toBe('PENDING_PAYMENT');
      expect((await send(raw, header)).status).toBe(200);
    });

    it('accepts a header with several v1 entries when one is right', async () => {
      const { orderId, paymentRef } = await pendingOrder();
      const raw = event('evt_multi', 'payment.succeeded', paymentRef);
      const [tPart, v1] = signPayload(raw, secret(), nowSec()).split(',');
      const res = await send(raw, `${tPart},v1=${'0'.repeat(64)},${v1}`);
      expect(res.status).toBe(200);
      expect((await orderOf(orderId)).status).toBe('PAID');
    });

    it('400 for a correctly signed body that is not JSON', async () => {
      expect((await send('not json')).status).toBe(400);
    });
  });

  describe('handling events', () => {
    it('payment.succeeded moves the order to PAID and records the event as processed', async () => {
      const { orderId, paymentRef } = await pendingOrder();
      const res = await send(event('evt_paid', 'payment.succeeded', paymentRef));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ received: true, result: 'applied' });

      const order = await orderOf(orderId);
      expect(order.status).toBe('PAID');
      expect(order.version).toBe(1);
      const row = await t.prisma.webhookEvent.findUniqueOrThrow({
        where: { providerEventId: 'evt_paid' },
      });
      expect(row.processedAt).toEqual(t.clock.now());
    });

    it('payment.failed cancels the order and gives the stock back', async () => {
      const { orderId, paymentRef, product } = await pendingOrder();
      expect(await stockOf(product.id)).toBe(3);
      const res = await send(event('evt_failed', 'payment.failed', paymentRef));
      expect(res.status).toBe(200);
      expect((await orderOf(orderId)).status).toBe('CANCELLED');
      expect(await stockOf(product.id)).toBe(5);
    });

    it('a duplicate event is a 200 and is not processed twice', async () => {
      const { orderId, paymentRef, product } = await pendingOrder();
      const raw = event('evt_dup', 'payment.failed', paymentRef);

      const first = await send(raw);
      const stockAfterFirst = await stockOf(product.id);
      // The provider retries with a NEW timestamp and signature: same event id.
      t.clock.advance(5_000);
      const second = await send(raw);

      expect(first.body.result).toBe('applied');
      expect(second.status).toBe(200);
      expect(second.body.result).toBe('duplicate');
      expect(await stockOf(product.id)).toBe(stockAfterFirst); // restocked once, not twice
      expect((await orderOf(orderId)).version).toBe(1);
      expect(await t.prisma.webhookEvent.count({ where: { providerEventId: 'evt_dup' } })).toBe(1);
    });

    it('an event that is illegal for the order state (paid after cancel) is a 200, nothing changes', async () => {
      const { orderId, paymentRef, product } = await pendingOrder();
      await send(event('evt_c1', 'payment.failed', paymentRef));
      const stock = await stockOf(product.id);

      const late = await send(event('evt_c2', 'payment.succeeded', paymentRef));
      expect(late.status).toBe(200);
      expect(late.body.result).toBe('ignored');
      expect((await orderOf(orderId)).status).toBe('CANCELLED');
      expect(await stockOf(product.id)).toBe(stock);
      // Kept for the record, but never marked as processed.
      const row = await t.prisma.webhookEvent.findUniqueOrThrow({
        where: { providerEventId: 'evt_c2' },
      });
      expect(row.processedAt).toBeNull();
    });

    it('an event for an unknown payment is a 200, not a 500', async () => {
      const res = await send(event('evt_ghost', 'payment.succeeded', 'pi_does_not_exist'));
      expect(res.status).toBe(200);
      expect(res.body.result).toBe('ignored');
    });

    it('a signed event of a type we do not handle is acknowledged and dropped', async () => {
      const res = await send(event('evt_other', 'customer.created', 'x'));
      expect(res.status).toBe(200);
      expect(res.body.result).toBe('ignored');
    });
  });
});
