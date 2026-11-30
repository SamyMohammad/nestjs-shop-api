import { Inject, Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { CONFIG, type Config } from '../config/config';

// One PrismaClient for the whole app: Nest providers are singletons by default.
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(CONFIG) config: Config) {
    super({
      adapter: new PrismaPg(
        { connectionString: config.databaseUrl, max: config.dbPoolMax },
        { schema: config.databaseSchema },
      ),
      transactionOptions: { maxWait: config.txMaxWaitMs, timeout: config.txTimeoutMs },
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  // A late hook on purpose: by now the HTTP server is closed, so no open request still needs
  // the database. (onModuleDestroy runs while requests are still being served.)
  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}
