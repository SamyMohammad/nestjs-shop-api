import type { INestApplication } from '@nestjs/common';
import { ProblemFilter } from './common/problem.filter';

// Everything `main.ts` does to the app besides creating and listening. The e2e tests call this
// too, because they build the app themselves and never run `main.ts`. The pair
// `createNestApplication({ rawBody: true })` + `configureApp(app)` is Nest's version of P1's `createApp`.
// Validation is per route (`ZodPipe` on the param), so there is no global pipe to register here.
export function configureApp(app: INestApplication): void {
  app.useGlobalFilters(new ProblemFilter());
  // Off by default: without it Prisma never disconnects on SIGINT/SIGTERM.
  app.enableShutdownHooks();
}
