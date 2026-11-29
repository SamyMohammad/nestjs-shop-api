import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

let postgres: StartedPostgreSqlContainer | undefined;

// One Postgres for the whole run. Test files read the URL with `inject('databaseUrl')`
// and isolate themselves: each one creates its own Postgres schema (see test/helpers.ts).
export async function setup(project: TestProject): Promise<void> {
  postgres = await new PostgreSqlContainer('postgres:18')
    // Every test file opens its own connection pool, all against this one server.
    .withCommand(['postgres', '-c', 'max_connections=300'])
    .start();
  project.provide('databaseUrl', postgres.getConnectionUri());
}

export async function teardown(): Promise<void> {
  await postgres?.stop();
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}
