import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // `generate` does not connect, so a missing DATABASE_URL must not break it.
  datasource: { url: process.env.DATABASE_URL ?? 'postgres://app:app@localhost:5435/app' },
});
