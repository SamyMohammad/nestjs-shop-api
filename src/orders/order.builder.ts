import type { PricingStrategy } from '../catalog/pricing';
import type { Prisma } from '../generated/prisma/client';

type ProductSnapshotSource = {
  id: string;
  sku: string;
  name: string;
  priceCents: number;
  currency: string;
};

// Builder pattern: collects the pieces of an order step by step and builds it in one go.
// Every line copies sku, name and the unit price the customer is charged, so later edits to the
// product (a new price, a rename) never change an order that already exists.
export class OrderBuilder {
  private userId?: string;
  private createdAt?: Date;
  private expiresAt?: Date;
  private currency?: string;
  private readonly lines: Prisma.OrderLineCreateWithoutOrderInput[] = [];
  private totalCents = 0;

  constructor(private readonly pricing: PricingStrategy) {}

  forUser(userId: string): this {
    this.userId = userId;
    return this;
  }

  placedAt(now: Date, ttlSeconds: number): this {
    this.createdAt = now;
    this.expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
    return this;
  }

  addLine(product: ProductSnapshotSource, qty: number): this {
    this.currency ??= product.currency;
    const unitPriceCents = this.pricing.unitPriceCents(product);
    const lineTotalCents = unitPriceCents * qty;
    this.totalCents += lineTotalCents;
    this.lines.push({
      product: { connect: { id: product.id } },
      skuSnapshot: product.sku,
      nameSnapshot: product.name,
      unitPriceCents,
      qty,
      lineTotalCents,
    });
    return this;
  }

  build(): Prisma.OrderCreateInput {
    if (!this.userId || !this.createdAt || !this.expiresAt || !this.currency) {
      throw new Error('OrderBuilder needs a user, a time and at least one line');
    }
    return {
      user: { connect: { id: this.userId } },
      totalCents: this.totalCents,
      currency: this.currency,
      createdAt: this.createdAt,
      expiresAt: this.expiresAt,
      lines: { create: this.lines },
    };
  }
}
