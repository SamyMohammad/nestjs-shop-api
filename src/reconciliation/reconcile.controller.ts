import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { CronSecretGuard } from './reconcile.guard';
import { ReconciliationService } from './reconciliation.service';

// A serverless instance sleeps between requests, so its timer cannot be relied on: there the
// platform's cron calls this instead. GET because that is what Vercel Cron sends. A repeated or
// simultaneous call is harmless (see ReconciliationService).
@Controller('internal')
export class ReconcileController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  @Get('reconcile')
  @UseGuards(CronSecretGuard)
  @Header('Cache-Control', 'no-store')
  reconcile() {
    return this.reconciliation.reconcile();
  }
}
