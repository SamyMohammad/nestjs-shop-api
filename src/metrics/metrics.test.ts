import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { addToCart, checkout, gateway, seedProduct } from '../../test/shop';
import { bearer, signUp, type TestUser } from '../../test/users';
import { OrdersService } from '../orders/orders.service';
import { MetricsServer } from './metrics.server';

describe('metrics', () => {
  let t: TestApp;
  let alice: TestUser;
  let bob: TestUser;
  beforeAll(async () => {
    t = await createTestApp({ env: { METRICS_PORT: '0' } });
    alice = await signUp(t, 'metrics-alice');
    bob = await signUp(t, 'metrics-bob');
  });
  afterAll(() => t.close());

  const metricsUrl = (path = '/metrics') =>
    `http://127.0.0.1:${t.app.get(MetricsServer).port}${path}`;
  const scrape = async () => (await fetch(metricsUrl())).text();
  // The value of one sample, e.g. sample(text, 'checkout_total', { outcome: 'success' }).
  function sample(text: string, name: string, labels: Record<string, string>): number {
    const line = text
      .split('\n')
      .find(
        (l) =>
          l.startsWith(`${name}{`) &&
          Object.entries(labels).every(([k, v]) => l.includes(`${k}="${v}"`)),
      );
    return line ? Number(line.slice(line.lastIndexOf(' ') + 1)) : 0;
  }
  const requests = (text: string, method: string, route: string, status: number) =>
    sample(text, 'http_request_duration_seconds_count', {
      method,
      route,
      status_code: String(status),
    });

  describe('server', () => {
    it('serves the Prometheus text format, including process metrics', async () => {
      const res = await fetch(metricsUrl());
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/plain');
      const text = await res.text();
      expect(text).toContain('process_resident_memory_bytes');
      expect(text).toContain('nodejs_eventloop_lag_seconds');
      expect(text).toContain('# TYPE http_request_duration_seconds histogram');
    });

    it.each([
      ['GET', '/'],
      ['GET', '/healthz'],
      ['POST', '/metrics'],
    ])('answers 404 to %s %s', async (method, path) => {
      expect((await fetch(metricsUrl(path), { method })).status).toBe(404);
    });

    it('is not reachable through the public app port', async () => {
      expect((await request(t.http).get('/metrics')).status).toBe(404);
    });
  });

  describe('http_request_duration_seconds', () => {
    it('labels requests with the route template, whatever answered them', async () => {
      const ids = [randomUUID(), randomUUID()] as const;
      const secret = 'zz-unknown-path-segment';
      await request(t.http).get(`/orders/${ids[0]}`); // 401 from the guard
      await request(t.http).get(`/orders/${ids[1]}`).set(bearer(alice)); // 404 from the service
      await request(t.http).post('/auth/register').send({ email: 'nope' }); // 422 from the pipe
      await request(t.http).get(`/${secret}/${ids[0]}?q=${secret}`); // no such route
      await request(t.http).post('/auth/login').set('content-type', 'application/json').send('{');

      const text = await scrape();
      expect(requests(text, 'GET', '/orders/:id', 401)).toBe(1);
      expect(requests(text, 'GET', '/orders/:id', 404)).toBe(1);
      expect(requests(text, 'POST', '/auth/register', 422)).toBe(1);
      expect(requests(text, 'GET', 'unmatched', 404)).toBeGreaterThanOrEqual(1);
      expect(requests(text, 'POST', 'unmatched', 400)).toBe(1);
      for (const raw of [...ids, secret]) expect(text).not.toContain(raw);
      expect(text).not.toContain('splat');
    });
  });

  describe('checkout_total', () => {
    const outcome = (text: string, value: string) =>
      sample(text, 'checkout_total', { outcome: value });

    it('starts every outcome at zero, so rates exist before the first event', async () => {
      const text = await scrape();
      for (const value of [
        'success',
        'replayed',
        'out_of_stock',
        'rejected',
        'payment_unavailable',
        'error',
      ]) {
        expect(text).toContain(`checkout_total{outcome="${value}"} 0`);
      }
    });

    it('counts each checkout once, under a fixed set of outcomes', async () => {
      const product = await seedProduct(t, { sku: 'METRIC-1', stock: 1 });
      await addToCart(t, alice, product.id);
      await addToCart(t, bob, product.id);
      const key = randomUUID();
      expect((await checkout(t, alice, key)).status).toBe(201);
      expect((await checkout(t, alice, key)).status).toBe(201); // replay
      expect((await checkout(t, bob)).status).toBe(409); // out of stock
      expect((await checkout(t, alice)).status).toBe(422); // empty cart
      // Same key, other payload: refused before the order logic runs.
      expect((await checkout(t, alice, key, { note: 'other' })).status).toBe(422);

      await t.prisma.product.update({ where: { id: product.id }, data: { stock: 5 } });
      gateway(t).failNextCreate();
      expect((await checkout(t, bob)).status).toBe(503);
      const broken = vi
        .spyOn(t.app.get(OrdersService), 'checkout')
        .mockRejectedValueOnce(new Error('unexpected'));
      expect((await checkout(t, bob)).status).toBe(500);
      broken.mockRestore();

      const text = await scrape();
      expect(outcome(text, 'success')).toBe(1);
      expect(outcome(text, 'replayed')).toBe(1);
      expect(outcome(text, 'out_of_stock')).toBe(1);
      expect(outcome(text, 'rejected')).toBe(2);
      expect(outcome(text, 'payment_unavailable')).toBe(1);
      expect(outcome(text, 'error')).toBe(1);
      expect(text.match(/^checkout_total\{/gm)).toHaveLength(6);
    });
  });
});

describe('metrics per app instance', () => {
  it('keeps a registry per app, closes the server with the app, and is off by default', async () => {
    const first = await createTestApp({ env: { METRICS_PORT: '0' } });
    const second = await createTestApp({ env: { METRICS_PORT: '0' } });
    const off = await createTestApp();
    const url = (t: TestApp) => `http://127.0.0.1:${t.app.get(MetricsServer).port}/metrics`;
    const firstUrl = url(first);
    try {
      await request(first.http).get('/only-on-the-first');
      expect(await (await fetch(firstUrl)).text()).toContain('route="unmatched"');
      expect(await (await fetch(url(second))).text()).not.toContain('route="unmatched"');
      expect(off.app.get(MetricsServer).port).toBeUndefined();
    } finally {
      await first.close();
      await second.close();
      await off.close();
    }
    await expect(fetch(firstUrl)).rejects.toThrow();
  });
});
