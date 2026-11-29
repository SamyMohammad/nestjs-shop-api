import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { addToCart, checkout, gateway, seedProduct } from '../../test/shop';
import { signUp } from '../../test/users';
import { ReconciliationJob } from './reconciliation.job';
import { ReconciliationService } from './reconciliation.service';

describe('reconciliation', () => {
  let t: TestApp;
  let n = 0;
  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    t = await createTestApp();
  });
  afterAll(() => t.close());

  const reconcile = () => t.app.get(ReconciliationService).reconcile();
  const pastExpiry = () => t.clock.advance((t.config.orderTtlSeconds + 1) * 1000);
  const orderOf = (id: string) => t.prisma.order.findUniqueOrThrow({ where: { id } });
  const stockOf = async (id: string) =>
    (await t.prisma.product.findUniqueOrThrow({ where: { id } })).stock;

  async function pendingOrder() {
    const user = await signUp(t, `rec${++n}`);
    const product = await seedProduct(t, { sku: `REC-${n}`, stock: 5 });
    await addToCart(t, user, product.id, 2);
    const res = await checkout(t, user);
    return { id: res.body.id as string, ref: res.body.paymentRef as string, product };
  }

  // These tests share one database and one fake clock, so each starts by settling what earlier
  // ones left behind.
  async function settle() {
    pastExpiry();
    await reconcile();
  }

  it('expires an unpaid order past its deadline and releases the stock', async () => {
    await settle();
    const { id, product } = await pendingOrder();
    expect(await stockOf(product.id)).toBe(3);

    pastExpiry();
    expect(await reconcile()).toEqual({ expired: 1, fixed: 0 });
    expect((await orderOf(id)).status).toBe('EXPIRED');
    expect(await stockOf(product.id)).toBe(5);
  });

  it('leaves an unpaid order alone while it is still inside its deadline', async () => {
    await settle();
    const { id, product } = await pendingOrder();
    expect(await reconcile()).toEqual({ expired: 0, fixed: 0 });
    expect((await orderOf(id)).status).toBe('PENDING_PAYMENT');
    expect(await stockOf(product.id)).toBe(3);
  });

  it('marks an order PAID when the provider says succeeded but the webhook never came', async () => {
    await settle();
    const { id, ref } = await pendingOrder();
    gateway(t).succeed(ref);

    expect(await reconcile()).toEqual({ expired: 0, fixed: 1 });
    expect((await orderOf(id)).status).toBe('PAID');
  });

  it('prefers PAID over EXPIRED when the payment arrived and the deadline has also passed', async () => {
    await settle();
    const { id, ref, product } = await pendingOrder();
    gateway(t).succeed(ref);
    pastExpiry();

    expect(await reconcile()).toEqual({ expired: 0, fixed: 1 });
    expect((await orderOf(id)).status).toBe('PAID');
    expect(await stockOf(product.id)).toBe(3); // still reserved: the customer paid
  });

  it('a second run changes nothing', async () => {
    await settle();
    const a = await pendingOrder();
    const b = await pendingOrder();
    gateway(t).succeed(b.ref);
    pastExpiry();

    expect(await reconcile()).toEqual({ expired: 1, fixed: 1 });
    expect(await reconcile()).toEqual({ expired: 0, fixed: 0 });
    expect((await orderOf(a.id)).status).toBe('EXPIRED');
    expect((await orderOf(b.id)).status).toBe('PAID');
    expect(await stockOf(a.product.id)).toBe(5); // restocked once
  });

  it('skips an order whose provider lookup fails and still handles the others', async () => {
    await settle();
    const broken = await pendingOrder();
    const fine = await pendingOrder();
    await t.prisma.order.update({ where: { id: broken.id }, data: { paymentRef: 'pi_unknown' } });
    pastExpiry();

    expect(await reconcile()).toEqual({ expired: 1, fixed: 0 });
    expect((await orderOf(broken.id)).status).toBe('PENDING_PAYMENT');
    expect((await orderOf(fine.id)).status).toBe('EXPIRED');
  });
});

describe('reconciliation job', () => {
  const make = (enabled: boolean) => {
    const reconcile = vi.fn().mockResolvedValue({ expired: 0, fixed: 0 });
    const job = new ReconciliationJob(
      { reconcile } as unknown as ReconciliationService,
      {
        reconciliationEnabled: enabled,
      } as never,
    );
    return { job, reconcile };
  };

  it('calls reconcile() when enabled', async () => {
    const { job, reconcile } = make(true);
    await job.run();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('does nothing when disabled by config (how the tests run)', async () => {
    const { job, reconcile } = make(false);
    await job.run();
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('survives a failing run', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const { job, reconcile } = make(true);
    reconcile.mockRejectedValueOnce(new Error('db down'));
    await expect(job.run()).resolves.toBeUndefined();
    await job.run();
    expect(reconcile).toHaveBeenCalledTimes(2);
  });
});
