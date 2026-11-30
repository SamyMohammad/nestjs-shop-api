import {
  Controller,
  Get,
  Inject,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HealthCheckService, PrismaHealthIndicator } from '@nestjs/terminus';
import { CONFIG, type Config } from '../config/config';
import { PrismaService } from '../prisma/prisma.service';

// Shorter than the 3 s timeout of the container HEALTHCHECK.
const PING_TIMEOUT_MS = 1_500;

@Controller()
export class HealthController implements OnModuleDestroy {
  private shuttingDown = false;

  constructor(
    private readonly health: HealthCheckService,
    private readonly database: PrismaHealthIndicator,
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  // The first shutdown hook: stop asking for traffic before anything is torn down.
  onModuleDestroy(): void {
    this.shuttingDown = true;
  }

  // Liveness: the process answers. No dependencies, or a database outage would make the
  // platform restart healthy containers (and every probe would keep a serverless database awake).
  @Get('healthz')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  // Readiness: send me traffic. The reason for a 503 goes to the log, never into the response.
  @Get('readyz')
  async ready(): Promise<{ status: 'ok' }> {
    if (this.shuttingDown) throw new ServiceUnavailableException('Shutting down');
    try {
      await this.health.check([
        () => this.database.pingCheck('database', this.prisma).withTimeout(PING_TIMEOUT_MS),
      ]);
    } catch {
      throw new ServiceUnavailableException('Not ready');
    }
    return { status: 'ok' };
  }

  @Get('version')
  version(): { sha: string } {
    return { sha: this.config.gitSha };
  }
}
