import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { CONFIG, type Config } from '../config/config';
import { ReconciliationService } from './reconciliation.service';

// Only the timer lives here; the logic is in ReconciliationService.
@Injectable()
export class ReconciliationJob {
  private readonly logger = new Logger(ReconciliationJob.name);
  private running = false;

  constructor(
    private readonly reconciliation: ReconciliationService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Interval('reconciliation', 60_000)
  async run(): Promise<void> {
    if (!this.config.reconciliationEnabled || this.running) return;
    this.running = true; // a slow run must not overlap with the next tick
    try {
      const summary = await this.reconciliation.reconcile();
      if (summary.expired || summary.fixed) this.logger.log(JSON.stringify(summary));
    } catch (error) {
      this.logger.error(error);
    } finally {
      this.running = false;
    }
  }
}
