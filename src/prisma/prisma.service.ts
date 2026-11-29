import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { CONFIG, type Config } from '../config/config';

// One PrismaClient for the whole app: Nest providers are singletons by default.
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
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

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
