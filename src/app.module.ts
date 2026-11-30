import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { TerminusModule } from '@nestjs/terminus';
import { AuthModule } from './auth/auth.module';
import { CartModule } from './cart/cart.module';
import { CatalogModule } from './catalog/catalog.module';
import { ClockModule } from './common/clock';
import { HttpDrain } from './common/http-drain';
import { ConfigModule } from './config/config.module';
import { HealthController } from './health/health.controller';
import { LoggingModule } from './logging/logging.module';
import { MetricsModule } from './metrics/metrics.module';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { WebhooksModule } from './payments/webhooks.module';
import { PrismaModule } from './prisma/prisma.module';
import { ReconciliationModule } from './reconciliation/reconciliation.module';
import { TelemetryModule } from './telemetry/telemetry.module';

@Module({
  imports: [
    ConfigModule,
    LoggingModule,
    MetricsModule,
    TelemetryModule,
    TerminusModule,
    ClockModule,
    PrismaModule,
    // forRoot() exactly once, here: it owns the app's timers (the SchedulerRegistry).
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
  providers: [HttpDrain],
})
export class AppModule {}
