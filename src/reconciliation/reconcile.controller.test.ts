import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { captureLogs } from '../../test/log-capture';
import { addToCart, checkout, gateway, seedProduct } from '../../test/shop';
import { signUp } from '../../test/users';
import { LOG_DESTINATION } from '../logging/logging.module';
import { ReconciliationService } from './reconciliation.service';

const SECRET = 'dev-only-cron-secret-0123';
const PATH = '/internal/reconcile';

describe('GET /internal/reconcile (the cron trigger)', () => {
  const logs = captureLogs();
  let t: TestApp;
  let n = 0;
  beforeAll(async () => {
    t = await createTestApp({
      env: { CRON_SECRET: SECRET, LOG_LEVEL: 'info' },
      override: (b) => b.overrideProvider(LOG_DESTINATION).useValue(logs.stream),
    });
  });
  afterAll(() => t.close());
  beforeEach(() => logs.clear());

  const run = (authorization = `Bearer ${SECRET}`) =>
    request(t.http).get(PATH).set('authorization', authorization);

  async function pendingOrder() {
    const user = await signUp(t, `cron${++n}`);
    const product = await seedProduct(t, { sku: `CRON-${n}`, stock: 5 });
    await addToCart(t, user, product.id, 2);
    const res = await checkout(t, user);
    return { id: res.body.id as string, ref: res.body.paymentRef as string, product };
  }

  it.each([
    ['no header', undefined],
    ['a wrong secret', 'Bearer dev-only-cron-secret-9999'],
    ['a prefix of the secret', `Bearer ${SECRET.slice(0, -1)}`],
    ['the secret and more', `Bearer ${SECRET}x`],
    ['the secret without a scheme', SECRET],
    ['another scheme', `Basic ${SECRET}`],
  ])('answers 401 to %s, and does not reconcile', async (_name, authorization) => {
    const reconcile = vi.spyOn(t.app.get(ReconciliationService), 'reconcile');
    const req = request(t.http).get(PATH);
    const res = await (authorization ? req.set('authorization', authorization) : req);
    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.text).not.toContain(SECRET);
    expect(reconcile).not.toHaveBeenCalled();
    reconcile.mockRestore();
  });

  it('reconciles, returns the summary and must not be cached', async () => {
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ expired: 0, fixed: 0 });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('never writes the secret to the logs', async () => {
    await run();
    await run('Bearer dev-only-wrong-secret-value');
    const lines = await logs.find((line) => 'res' in line);
    expect(lines.length).toBeGreaterThan(0);
    expect(logs.raw()).not.toContain(SECRET);
    expect(logs.raw()).not.toContain('dev-only-wrong-secret-value');
  });

  // Cron delivery can repeat: the same run can arrive twice, even at the same moment.
  it('settles every order exactly once under concurrent and repeated deliveries', async () => {
    const unpaid = [await pendingOrder(), await pendingOrder(), await pendingOrder()];
    const paid = await pendingOrder();
    gateway(t).succeed(paid.ref);
    t.clock.advance((t.config.orderTtlSeconds + 1) * 1000);

    const results = await Promise.all(Array.from({ length: 8 }, () => run()));
    results.push(await run());

    expect(results.map((r) => r.status)).toEqual(Array(9).fill(200));
    const total = (key: 'expired' | 'fixed') =>
      results.reduce((sum, r) => sum + (r.body as Record<typeof key, number>)[key], 0);
    expect({ expired: total('expired'), fixed: total('fixed') }).toEqual({ expired: 3, fixed: 1 });
    expect(results.at(-1)?.body).toEqual({ expired: 0, fixed: 0 });

    for (const { id, product } of unpaid) {
      const order = await t.prisma.order.findUniqueOrThrow({ where: { id } });
      expect(order).toMatchObject({ status: 'EXPIRED', version: 1 });
      const { stock } = await t.prisma.product.findUniqueOrThrow({ where: { id: product.id } });
      expect(stock).toBe(5); // restocked once
    }
    const order = await t.prisma.order.findUniqueOrThrow({ where: { id: paid.id } });
    expect(order).toMatchObject({ status: 'PAID', version: 1 });
  });

  it('is the path vercel.json schedules', async () => {
    const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
      crons: { path: string }[];
    };
    const res = await request(t.http)
      .get(vercel.crons[0]?.path ?? '')
      .set('authorization', `Bearer ${SECRET}`);
    expect(res.status).toBe(200);
  });
});

describe('GET /internal/reconcile without CRON_SECRET', () => {
  it.each<Record<string, string>>([{}, { CRON_SECRET: '' }])('does not exist (%o)', async (env) => {
    const t = await createTestApp({ env });
    const reconcile = vi.spyOn(t.app.get(ReconciliationService), 'reconcile');
    try {
      for (const authorization of ['', 'Bearer ', 'Bearer undefined']) {
        const res = await request(t.http).get(PATH).set('authorization', authorization);
        expect(res.status).toBe(404);
      }
      expect(reconcile).not.toHaveBeenCalled();
    } finally {
      await t.close();
    }
  });
});
