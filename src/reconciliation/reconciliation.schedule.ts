import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CONFIG, type Config } from '../config/config';
import { ReconciliationJob } from './reconciliation.job';

// The timer. Registered by hand because the interval comes from the config, which `@Interval()`
// cannot read. ScheduleModule clears everything in its registry on shutdown.
@Injectable()
export class ReconciliationSchedule implements OnModuleInit {
  constructor(
    private readonly registry: SchedulerRegistry,
    private readonly job: ReconciliationJob,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  onModuleInit(): void {
    const timer = setInterval(() => void this.job.run(), this.config.reconciliationIntervalMs);
    this.registry.addInterval('reconciliation', timer);
  }
}
