import { Module } from '@nestjs/common';
import { FakeStripeAdapter } from './fake-stripe.adapter';
import { PAYMENT_GATEWAY } from './payment-gateway';

// Swap the adapter here (or with `overrideProvider` in a test) to talk to a real provider.
@Module({
  providers: [{ provide: PAYMENT_GATEWAY, useClass: FakeStripeAdapter }],
  exports: [PAYMENT_GATEWAY],
})
export class PaymentsModule {}
