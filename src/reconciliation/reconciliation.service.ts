import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../common/clock';
import { OrdersService } from '../orders/orders.service';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../payments/payment-gateway';
import { PrismaService } from '../prisma/prisma.service';
import { UnitOfWork } from '../prisma/unit-of-work';

// Webhooks can be lost, so something must compare our orders with the provider's truth.
// Plain method on purpose: the job only calls it, and tests call it directly (no timers).
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly orders: OrdersService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // Safe to run any number of times: an order that already moved on is no longer PENDING_PAYMENT,
  // so a second run finds nothing to do.
  async reconcile(): Promise<{ expired: number; fixed: number }> {
    const now = this.clock.now();
    const pending = await this.prisma.order.findMany({
      where: {
        status: 'PENDING_PAYMENT',
        OR: [{ expiresAt: { lte: now } }, { paymentRef: { not: null } }],
      },
      orderBy: { createdAt: 'asc' },
      take: 200, // a batch per run; the next run takes the rest
    });

    let expired = 0;
    let fixed = 0;
    for (const order of pending) {
      try {
        // (b) first: money already arrived (missed webhook) beats "the time is up".
        const paid =
          order.paymentRef !== null &&
          (await this.gateway.getPayment(order.paymentRef)).status === 'succeeded';
        if (paid) {
          await this.uow.run((tx) => this.orders.transition(tx, order.id, 'PAID'));
          fixed++;
        } else if (order.expiresAt <= now) {
          // (a) unpaid and out of time: release the reserved stock.
          await this.uow.run((tx) => this.orders.transition(tx, order.id, 'EXPIRED'));
          expired++;
        }
      } catch (error) {
        // One bad order (provider hiccup, a webhook won the race) must not stop the others.
        this.logger.warn(`order ${order.id} skipped: ${String(error)}`);
      }
    }
    return { expired, fixed };
  }
}
