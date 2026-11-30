import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { toProblem } from '../common/problem.filter';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { hashRequest } from '../idempotency/request-hash';
import { MetricsService, type CheckoutOutcome } from '../metrics/metrics.service';
import { OrdersService, OutOfStockError } from './orders.service';

function outcomeOf(error: unknown): CheckoutOutcome {
  if (error instanceof OutOfStockError) return 'out_of_stock';
  if (error instanceof ServiceUnavailableException) return 'payment_unavailable';
  return toProblem(error, '').status < 500 ? 'rejected' : 'error';
}

// Facade: the controller calls one method; idempotency, stock, order and payment stay behind it.
@Injectable()
export class CheckoutFacade {
  constructor(
    private readonly idempotency: IdempotencyService,
    private readonly orders: OrdersService,
    private readonly metrics: MetricsService,
  ) {}

  async checkout(user: AuthUser, key: string, body: unknown) {
    const route = '/orders/checkout';
    // Counted exactly once per call, whichever way it ends.
    let outcome: CheckoutOutcome | undefined;
    try {
      const result = await this.idempotency.run(
        { userId: user.id, key, requestHash: hashRequest(`POST ${route}`, body), instance: route },
        async () => {
          try {
            const { order, clientSecret } = await this.orders.checkout(user.id);
            outcome = 'success';
            return { status: 201, body: { ...order, clientSecret } };
          } catch (error) {
            outcome = outcomeOf(error);
            throw error;
          }
        },
      );
      if (result.replayed) outcome = 'replayed';
      return result;
    } catch (error) {
      // Refused before the order logic ran (Idempotency-Key conflicts), or failed after it.
      if (outcome === undefined || outcome === 'success') outcome = outcomeOf(error);
      throw error;
    } finally {
      if (outcome) this.metrics.countCheckout(outcome);
    }
  }
}
