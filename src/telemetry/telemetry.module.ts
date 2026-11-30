import { Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { shutdownTracing } from './tracing-handle';

// Well inside Docker's 10 s stop timeout.
const FLUSH_TIMEOUT_MS = 3_000;

// Nest ends the process after its shutdown hooks, so the last spans are flushed inside one.
// `onApplicationShutdown` runs after the HTTP server has closed: every request span has ended.
@Injectable()
class TracingFlush implements OnApplicationShutdown {
  private readonly logger = new Logger(TracingFlush.name);

  async onApplicationShutdown(): Promise<void> {
    await shutdownTracing(FLUSH_TIMEOUT_MS, (error) =>
      this.logger.warn(`could not flush traces: ${String(error)}`),
    );
  }
}

@Module({ providers: [TracingFlush] })
export class TelemetryModule {}
