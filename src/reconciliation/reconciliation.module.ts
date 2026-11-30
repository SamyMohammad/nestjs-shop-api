import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { PaymentsModule } from '../payments/payments.module';
import { ReconciliationJob } from './reconciliation.job';
import { ReconciliationSchedule } from './reconciliation.schedule';
import { ReconciliationService } from './reconciliation.service';

@Module({
  imports: [OrdersModule, PaymentsModule],
  providers: [ReconciliationService, ReconciliationJob, ReconciliationSchedule],
  exports: [ReconciliationService],
})
export class ReconciliationModule {}
