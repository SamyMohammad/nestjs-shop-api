import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { PRICING, type PricingStrategy } from '../catalog/pricing';
import { AppError } from '../common/app-error';
import { CLOCK, type Clock } from '../common/clock';
import { CONFIG, type Config } from '../config/config';
import type { OrderStatus } from '../generated/prisma/enums';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../payments/payment-gateway';
import { PrismaService } from '../prisma/prisma.service';
import { UnitOfWork, type Tx } from '../prisma/unit-of-work';
import { assertTransition } from './order-state';
import { OrderBuilder } from './order.builder';

export class OutOfStockError extends AppError {
  constructor(sku: string) {
    super(409, `Not enough stock for ${sku}`, { sku });
  }
}

type OrderWithLines = Awaited<ReturnType<OrdersService['loadOrder']>>;

export function toOrderView(order: NonNullable<OrderWithLines>) {
  return {
    id: order.id,
    status: order.status,
    totalCents: order.totalCents,
    currency: order.currency,
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
    paymentRef: order.paymentRef,
    lines: order.lines.map((l) => ({
      productId: l.productId,
      sku: l.skuSnapshot,
      name: l.nameSnapshot,
      unitPriceCents: l.unitPriceCents,
      qty: l.qty,
      lineTotalCents: l.lineTotalCents,
    })),
  };
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    @Inject(PRICING) private readonly pricing: PricingStrategy,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async checkout(userId: string) {
    // One transaction: reserve stock, create the order, empty the cart. If any line is short,
    // everything rolls back, so there is never a half-reserved order.
    const created = await this.uow.run(async (tx) => {
      const cart = await tx.cart.findUnique({
        where: { userId },
        include: { items: { include: { product: true } } },
      });
      if (!cart || cart.items.length === 0) throw new AppError(422, 'Cart is empty');

      const builder = new OrderBuilder(this.pricing)
        .forUser(userId)
        .placedAt(this.clock.now(), this.config.orderTtlSeconds);
      // Same lock order for every checkout (by product id), so two carts sharing products
      // queue up on the row locks instead of deadlocking.
      const items = [...cart.items].sort((a, b) => a.productId.localeCompare(b.productId));
      for (const { product, qty } of items) {
        if (!product.active) throw new AppError(409, `${product.sku} is no longer available`);
        // Atomic conditional decrement. If another checkout got the last units first, Postgres
        // re-checks `stock >= qty` on the updated row and this matches 0 rows. No read-then-write.
        const { count } = await tx.product.updateMany({
          where: { id: product.id, stock: { gte: qty } },
          data: { stock: { decrement: qty } },
        });
        if (count === 0) throw new OutOfStockError(product.sku);
        builder.addLine(product, qty);
      }

      // Two parallel checkouts of the same cart: the second one finds the items already gone.
      const cleared = await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      if (cleared.count !== items.length) throw new AppError(409, 'Cart changed during checkout');

      return tx.order.create({ data: builder.build() });
    });

    // The payment provider is called after the commit: a network call must not hold a
    // database transaction (and its connection) open.
    try {
      const payment = await this.gateway.createPayment(created);
      const order = await this.prisma.order.update({
        where: { id: created.id },
        data: { paymentRef: payment.ref },
        include: { lines: true },
      });
      return { order: toOrderView(order), clientSecret: payment.clientSecret };
    } catch (error) {
      this.logger.warn(`payment creation failed for order ${created.id}: ${String(error)}`);
      await this.undoCheckout(created.id, userId);
      throw new ServiceUnavailableException('Payment provider unavailable, try again');
    }
  }

  // The provider failed, so give the customer their stock and their cart back.
  private async undoCheckout(orderId: string, userId: string): Promise<void> {
    await this.uow.run(async (tx) => {
      const order = await this.transition(tx, orderId, 'CANCELLED');
      const cart = await tx.cart.findUniqueOrThrow({ where: { userId } });
      await tx.cartItem.createMany({
        data: order.lines.map((l) => ({ cartId: cart.id, productId: l.productId, qty: l.qty })),
        skipDuplicates: true,
      });
    });
  }

  // The one place an order changes status. Checks the state machine, bumps `version` (a
  // concurrent change makes the update match 0 rows), and puts stock back when an order dies.
  async transition(tx: Tx, orderId: string, to: OrderStatus) {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { lines: true } });
    if (!order) throw new NotFoundException('Order not found');
    assertTransition(order.status, to);

    const { count } = await tx.order.updateMany({
      where: { id: orderId, version: order.version },
      data: { status: to, version: { increment: 1 } },
    });
    if (count === 0) throw new AppError(409, 'Order was changed by someone else, retry');

    if (to === 'CANCELLED' || to === 'EXPIRED') {
      const lines = [...order.lines].sort((a, b) => a.productId.localeCompare(b.productId));
      for (const line of lines) {
        await tx.product.update({
          where: { id: line.productId },
          data: { stock: { increment: line.qty } },
        });
      }
    }
    return order;
  }

  loadOrder(id: string) {
    return this.prisma.order.findUnique({ where: { id }, include: { lines: true } });
  }

  async list(userId: string) {
    const orders = await this.prisma.order.findMany({
      where: { userId },
      include: { lines: true },
      orderBy: { createdAt: 'desc' },
    });
    return orders.map(toOrderView);
  }

  async get(user: AuthUser, id: string) {
    return toOrderView(await this.loadOwned(user, id));
  }

  async cancel(user: AuthUser, id: string) {
    await this.loadOwned(user, id);
    await this.uow.run((tx) => this.transition(tx, id, 'CANCELLED'));
    return this.get(user, id);
  }

  // BOLA (broken object level authorization): knowing an order id must not be enough.
  // Someone else's order answers 404, the same as a missing one, so ids can't be probed.
  private async loadOwned(user: AuthUser, id: string) {
    const order = await this.loadOrder(id);
    if (!order || (order.userId !== user.id && user.role !== 'ADMIN')) {
      throw new NotFoundException('Order not found');
    }
    return order;
  }
}
