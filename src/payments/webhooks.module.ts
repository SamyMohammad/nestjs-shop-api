import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';

// Separate from PaymentsModule: OrdersModule imports PaymentsModule (for the gateway), and the
// webhook needs OrdersService, so putting it in PaymentsModule would be a circular import.
@Module({
  imports: [OrdersModule],
  controllers: [WebhookController],
  providers: [WebhookService],
})
export class WebhooksModule {}
