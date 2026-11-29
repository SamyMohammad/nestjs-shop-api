import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { hashRequest } from '../idempotency/request-hash';
import { OrdersService } from './orders.service';

// Facade: the controller calls one method; idempotency, stock, order and payment stay behind it.
@Injectable()
export class CheckoutFacade {
  constructor(
    private readonly idempotency: IdempotencyService,
    private readonly orders: OrdersService,
  ) {}

  checkout(user: AuthUser, key: string, body: unknown) {
    const route = '/orders/checkout';
    return this.idempotency.run(
      { userId: user.id, key, requestHash: hashRequest(`POST ${route}`, body), instance: route },
      async () => {
        const { order, clientSecret } = await this.orders.checkout(user.id);
        return { status: 201, body: { ...order, clientSecret } };
      },
    );
  }
}
