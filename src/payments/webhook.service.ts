import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../common/clock';
import { Prisma } from '../generated/prisma/client';
import { canTransition } from '../orders/order-state';
import { OrdersService } from '../orders/orders.service';
import { UnitOfWork } from '../prisma/unit-of-work';

export type PaymentEvent = {
  id: string;
  type: 'payment.succeeded' | 'payment.failed';
  data: { paymentRef: string };
};
export type WebhookResult = 'applied' | 'duplicate' | 'ignored';

@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  constructor(
    private readonly uow: UnitOfWork,
    private readonly orders: OrdersService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(event: PaymentEvent): Promise<WebhookResult> {
    try {
      return await this.uow.run((tx) => this.apply(tx, event));
    } catch (error) {
      // The event id is unique: the insert below fails when we have seen this event before.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return 'duplicate';
      }
      throw error;
    }
  }

  // The event row and the order change are ONE transaction: they commit together or not at all.
  // (Inserting the event first and then crashing would mark it processed without applying it.
  // The general fix for "write to the DB and tell someone" is P3's outbox.)
  private async apply(tx: Prisma.TransactionClient, event: PaymentEvent): Promise<WebhookResult> {
    const now = this.clock.now();
    await tx.webhookEvent.create({
      data: { providerEventId: event.id, type: event.type, receivedAt: now },
    });

    const order = await tx.order.findUnique({ where: { paymentRef: event.data.paymentRef } });
    const to = event.type === 'payment.succeeded' ? 'PAID' : 'CANCELLED';
    // Providers don't guarantee order or uniqueness of events, so "this makes no sense now" is
    // a normal case: answer 2xx (a 4xx/5xx would make them retry the same event for days), log it,
    // and leave the event row with processedAt = null.
    if (!order) {
      this.logger.warn(`event ${event.id}: no order for payment ${event.data.paymentRef}`);
      return 'ignored';
    }
    if (!canTransition(order.status, to)) {
      this.logger.warn(`event ${event.id}: order ${order.id} is ${order.status}, cannot go ${to}`);
      return 'ignored';
    }

    await this.orders.transition(tx, order.id, to);
    await tx.webhookEvent.update({
      where: { providerEventId: event.id },
      data: { processedAt: now },
    });
    return 'applied';
  }
}
