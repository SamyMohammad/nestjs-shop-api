import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { IdempotencyModule } from '../idempotency/idempotency.module';
import { PaymentsModule } from '../payments/payments.module';
import { CheckoutFacade } from './checkout.facade';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [AuthModule, CatalogModule, IdempotencyModule, PaymentsModule],
  controllers: [OrdersController],
  providers: [OrdersService, CheckoutFacade],
  exports: [OrdersService],
})
export class OrdersModule {}
