import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from './auth/auth.module';
import { CartModule } from './cart/cart.module';
import { CatalogModule } from './catalog/catalog.module';
import { ClockModule } from './common/clock';
import { ConfigModule } from './config/config.module';
import { HealthController } from './health/health.controller';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { WebhooksModule } from './payments/webhooks.module';
import { PrismaModule } from './prisma/prisma.module';
import { ReconciliationModule } from './reconciliation/reconciliation.module';

@Module({
  imports: [
    ConfigModule,
    ClockModule,
    PrismaModule,
    // forRoot() exactly once, here: it owns the timers for every @Interval/@Cron in the app.
    ScheduleModule.forRoot(),
    AuthModule,
    CatalogModule,
    CartModule,
    PaymentsModule,
    OrdersModule,
    WebhooksModule,
    ReconciliationModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
