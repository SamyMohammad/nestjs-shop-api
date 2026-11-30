import { defineConfig } from 'prisma/config';

// `||`, not `??`: compose and CI often define a variable and leave it empty.
const url =
  // The direct connection, when DATABASE_URL goes through a pooler: `migrate` takes a session-level
  // advisory lock, which a transaction-mode pooler cannot keep.
  process.env.DIRECT_URL ||
  process.env.DATABASE_URL ||
  // The database of compose.yaml. `generate` does not connect, so it needs no environment at all.
  'postgres://app:app@localhost:5439/app';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url },
});
