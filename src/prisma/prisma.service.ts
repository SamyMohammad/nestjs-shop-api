import { Inject, Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { attachDatabasePool } from '@vercel/functions';
import { Pool } from 'pg';
import { PrismaClient } from '../generated/prisma/client';
import { CONFIG, type Config } from '../config/config';

// Short on Vercel: the instance is kept running until its idle connections are closed.
const VERCEL_IDLE_TIMEOUT_MS = 5_000;

function databaseAdapter(config: Config): PrismaPg {
  const connection = { connectionString: config.databaseUrl, max: config.dbPoolMax };
  const options = { schema: config.databaseSchema };
  if (!config.onVercel) return new PrismaPg(connection, options);
  // Fluid compute suspends an idle instance, and a suspended one cannot close its idle
  // connections: they would stay open on the database side. `attachDatabasePool` needs the pool
  // itself, so we create it. `disposeExternalPool`: `$disconnect` still ends it.
  const pool = new Pool({ ...connection, idleTimeoutMillis: VERCEL_IDLE_TIMEOUT_MS });
  attachDatabasePool(pool);
  return new PrismaPg(pool, { ...options, disposeExternalPool: true });
}

// One PrismaClient for the whole app: Nest providers are singletons by default.
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(CONFIG) config: Config) {
    super({
      adapter: databaseAdapter(config),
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
