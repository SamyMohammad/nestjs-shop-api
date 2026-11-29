import { describe, expect, it } from 'vitest';
import { PercentOffPricing, StandardPricing } from '../catalog/pricing';
import { OrderBuilder } from './order.builder';

const now = new Date('2026-06-01T12:00:00Z');
const mug = { id: 'p1', sku: 'MUG', name: 'Mug', priceCents: 1250, currency: 'USD' };
const book = { id: 'p2', sku: 'BOOK', name: 'Book', priceCents: 3000, currency: 'USD' };

describe('OrderBuilder', () => {
  it('copies sku, name and unit price into the lines and sums the total', () => {
    const order = new OrderBuilder(new StandardPricing())
      .forUser('u1')
      .placedAt(now, 1800)
      .addLine(mug, 2)
      .addLine(book, 1)
      .build();

    expect(order.totalCents).toBe(5500);
    expect(order.currency).toBe('USD');
    expect(order.expiresAt).toEqual(new Date('2026-06-01T12:30:00Z'));
    expect(order.lines?.create).toEqual([
      expect.objectContaining({
        skuSnapshot: 'MUG',
        nameSnapshot: 'Mug',
        unitPriceCents: 1250,
        qty: 2,
        lineTotalCents: 2500,
      }),
      expect.objectContaining({ skuSnapshot: 'BOOK', unitPriceCents: 3000, lineTotalCents: 3000 }),
    ]);
  });

  it('snapshots the price the strategy charged, not the list price', () => {
    const order = new OrderBuilder(new PercentOffPricing(20))
      .forUser('u1')
      .placedAt(now, 60)
      .addLine(mug, 1)
      .build();
    expect(order.totalCents).toBe(1000);
    expect(order.lines?.create).toEqual([expect.objectContaining({ unitPriceCents: 1000 })]);
  });

  it('refuses to build an incomplete order', () => {
    const builder = new OrderBuilder(new StandardPricing()).forUser('u1').placedAt(now, 60);
    expect(() => builder.build()).toThrow();
  });
});
