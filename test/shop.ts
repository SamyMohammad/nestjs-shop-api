import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { FakeStripeAdapter } from '../src/payments/fake-stripe.adapter';
import { PAYMENT_GATEWAY } from '../src/payments/payment-gateway';
import type { TestApp } from './helpers';
import { bearer, type TestUser } from './users';

export function seedProduct(
  t: TestApp,
  data: { sku: string; priceCents?: number; stock?: number; id?: string },
) {
  return t.prisma.product.create({
    data: { name: data.sku, priceCents: 1000, stock: 10, ...data },
  });
}

export async function addToCart(t: TestApp, user: TestUser, productId: string, qty = 1) {
  const res = await request(t.http).post('/cart/items').set(bearer(user)).send({ productId, qty });
  if (res.status !== 201) throw new Error(`add to cart failed: ${res.text}`);
}

// A new Idempotency-Key per call unless the test passes one.
export function checkout(
  t: TestApp,
  user: TestUser,
  key: string = randomUUID(),
  body: object = {},
) {
  return request(t.http)
    .post('/orders/checkout')
    .set(bearer(user))
    .set('Idempotency-Key', key)
    .send(body);
}

export const gateway = (t: TestApp) => t.app.get<FakeStripeAdapter>(PAYMENT_GATEWAY);
