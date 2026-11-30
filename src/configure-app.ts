import type { INestApplication } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import type { Logger as PinoInstance } from 'pino';
import { ProblemFilter } from './common/problem.filter';
import { createHttpLogger } from './logging/logger';
import { APP_LOGGER } from './logging/logging.module';
import { MetricsService } from './metrics/metrics.service';

// Everything `main.ts` does to the app besides creating and listening. The e2e tests call this
// too, because they build the app themselves and never run `main.ts`. The pair
// `createNestApplication({ rawBody: true })` + `configureApp(app)` is Nest's version of P1's `createApp`.
// Validation is per route (`ZodPipe` on the param), so there is no global pipe to register here.
export function configureApp(app: INestApplication): void {
  app.useLogger(app.get(Logger));
  // Mounted before `init()`, so both run ahead of the body parser: a request with broken JSON
  // still gets a request id, a log line and a metric.
  app.use(createHttpLogger(app.get<PinoInstance>(APP_LOGGER)));
  app.use(app.get(MetricsService).httpMiddleware());
  app.useGlobalFilters(new ProblemFilter());
  // Off by default: without it nothing is closed or flushed on SIGTERM. `useProcessExit`: exit
  // with code 0 after the hooks. The default re-sends the signal to itself, which Linux ignores
  // when node is PID 1 in a container.
  app.enableShutdownHooks([], { useProcessExit: true });
}
