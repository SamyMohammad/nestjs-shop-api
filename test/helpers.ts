import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication, Type } from '@nestjs/common';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { Client } from 'pg';
import type { Server } from 'node:http';
import { inject } from 'vitest';
import { AppModule } from '../src/app.module';
import { CLOCK } from '../src/common/clock';
import { CONFIG, loadConfig, type Config } from '../src/config/config';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { FakeClock } from './fake-clock';

const MIGRATIONS = join(process.cwd(), 'prisma', 'migrations');

// Runs every migration.sql in a fresh schema. `prisma migrate deploy` always targets the schema of
// its own connection URL, so for per-file schemas we apply the generated SQL ourselves:
// `SET search_path` makes the unqualified `CREATE TABLE "User"` land in our schema.
export async function createSchema(): Promise<{ schema: string; drop: () => Promise<void> }> {
  const schema = `t_${randomBytes(6).toString('hex')}`;
  const client = new Client({ connectionString: inject('databaseUrl') });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    for (const dir of readdirSync(MIGRATIONS).sort()) {
      if (dir.endsWith('.toml')) continue;
      await client.query(readFileSync(join(MIGRATIONS, dir, 'migration.sql'), 'utf8'));
    }
  } finally {
    await client.end();
  }
  return {
    schema,
    drop: async () => {
      const admin = new Client({ connectionString: inject('databaseUrl') });
      await admin.connect();
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    },
  };
}

export type TestApp = {
  app: INestApplication;
  // For supertest: `request(t.http)`
  http: Server;
  prisma: PrismaService;
  config: Config;
  clock: FakeClock;
  schema: string;
  close: () => Promise<void>;
};

export type TestAppOptions = {
  // Same names as the real environment variables, e.g. { PRICING: 'percent-off' }.
  env?: Record<string, string>;
  // Extra modules, e.g. a test-only controller.
  extraImports?: Type[];
  // Swap providers: `(b) => b.overrideProvider(PAYMENT_GATEWAY).useValue(fake)`.
  override?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
};

// What each test file calls once: a whole Nest app wired to its own schema and a fake clock.
// It does what main.ts does (rawBody + configureApp), because e2e tests never run main.ts.
export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const { schema, drop } = await createSchema();
  const config = loadConfig({
    DATABASE_URL: inject('databaseUrl'),
    DATABASE_SCHEMA: schema,
    JWT_SECRET: 'test-secret-test-secret-test-secret-32',
    WEBHOOK_SECRET: 'dev-only-test-secret-value',
    RECONCILIATION_ENABLED: 'false',
    SCRYPT_N: '1024',
    // Quiet unless a test captures the logs (see src/logging/logging.test.ts).
    LOG_LEVEL: 'silent',
    // Generous: parallel checkouts must never fail on Prisma's pool/transaction defaults (P2028).
    DB_POOL_MAX: '20',
    TX_MAX_WAIT_MS: '30000',
    TX_TIMEOUT_MS: '60000',
    ...options.env,
  });
  const clock = new FakeClock();

  let builder = Test.createTestingModule({
    imports: [AppModule, ...(options.extraImports ?? [])],
  })
    .overrideProvider(CONFIG)
    .useValue(config)
    .overrideProvider(CLOCK)
    .useValue(clock);
  if (options.override) builder = options.override(builder);

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  configureApp(app);
  await app.init();

  return {
    app,
    http: app.getHttpServer() as Server,
    prisma: app.get(PrismaService),
    config,
    clock,
    schema,
    close: async () => {
      await app.close(); // also runs PrismaService.onApplicationShutdown
      await drop();
    },
  };
}
