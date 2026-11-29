import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AppError } from '../common/app-error';
import { PRICING, type PricingStrategy } from '../catalog/pricing';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(PRICING) private readonly pricing: PricingStrategy,
  ) {}

  // The cart stores only product + qty. Prices are computed on every read, so a price change
  // shows up immediately; the price is frozen only at checkout (the order line snapshot).
  async view(userId: string) {
    const cart = await this.prisma.cart.findUnique({
      where: { userId },
      include: { items: { include: { product: true }, orderBy: { product: { sku: 'asc' } } } },
    });
    const items = (cart?.items ?? []).map(({ product, qty }) => {
      const unitPriceCents = this.pricing.unitPriceCents(product);
      return {
        productId: product.id,
        sku: product.sku,
        name: product.name,
        qty,
        unitPriceCents,
        lineTotalCents: unitPriceCents * qty,
      };
    });
    return {
      items,
      totalCents: items.reduce((sum, line) => sum + line.lineTotalCents, 0),
      currency: cart?.items[0]?.product.currency ?? null,
    };
  }

  async add(userId: string, productId: string, qty: number) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product || !product.active) throw new NotFoundException('Product not found');

    const cart = await this.prisma.cart.upsert({
      where: { userId },
      create: { userId },
      update: {},
      include: { items: { include: { product: { select: { currency: true } } }, take: 1 } },
    });
    // One total needs one currency, so a cart holds one currency.
    const held = cart.items[0]?.product.currency;
    if (held && held !== product.currency) {
      throw new AppError(
        409,
        `Cart holds ${held} items, this product costs in ${product.currency}`,
      );
    }

    await this.prisma.cartItem.upsert({
      where: { cartId_productId: { cartId: cart.id, productId } },
      create: { cartId: cart.id, productId, qty },
      update: { qty: { increment: qty } },
    });
    return this.view(userId);
  }

  async setQty(userId: string, productId: string, qty: number) {
    const { count } = await this.prisma.cartItem.updateMany({
      where: { productId, cart: { userId } },
      data: { qty },
    });
    if (count === 0) throw new NotFoundException('Item is not in the cart');
    return this.view(userId);
  }

  async remove(userId: string, productId: string): Promise<void> {
    // deleteMany: removing something that is already gone is fine (DELETE is idempotent).
    await this.prisma.cartItem.deleteMany({ where: { productId, cart: { userId } } });
  }
}
