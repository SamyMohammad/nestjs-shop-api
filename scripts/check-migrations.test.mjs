import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { checkSql } from './check-migrations.mjs';

const SCRIPT = fileURLToPath(new URL('./check-migrations.mjs', import.meta.url));
const rules = (sql) => checkSql(sql).violations.map((v) => v.rule);

describe('destructive statements', () => {
  it.each([
    ['DROP TABLE', 'DROP TABLE "Order";'],
    ['DROP TABLE', 'drop table if exists orders cascade;'],
    ['DROP COLUMN', 'ALTER TABLE "User" DROP COLUMN "email";'],
    // COLUMN is optional in Postgres.
    ['DROP COLUMN', 'ALTER TABLE "User" DROP "email";'],
    ['DROP COLUMN', 'ALTER TABLE ONLY public."User" DROP IF EXISTS email;'],
    ['DROP COLUMN', 'ALTER TABLE "User" ADD COLUMN "a" TEXT,\n  DROP COLUMN "b";'],
    ['RENAME', 'ALTER TABLE "User" RENAME TO "Account";'],
    ['RENAME', 'ALTER TABLE "User" RENAME COLUMN "email" TO "mail";'],
    ['RENAME', "ALTER TYPE \"Role\" RENAME VALUE 'USER' TO 'MEMBER';"],
    // The form Prisma generates.
    ['ALTER COLUMN TYPE', 'ALTER TABLE "Product" ALTER COLUMN "stock" SET DATA TYPE BIGINT;'],
    ['ALTER COLUMN TYPE', 'ALTER TABLE "Product" ALTER "stock" TYPE BIGINT;'],
    ['SET NOT NULL', 'ALTER TABLE "Order" ALTER COLUMN "paymentRef" SET NOT NULL;'],
    ['SET NOT NULL', 'alter table t alter column c\n  set\n  not null;'],
    ['TRUNCATE', 'TRUNCATE "WebhookEvent";'],
    // A DO block runs its body, so the body is checked too.
    ['DROP TABLE', 'DO $$ BEGIN DROP TABLE t; END $$;'],
  ])('flags %s: %s', (rule, sql) => {
    expect(rules(sql)).toEqual([rule]);
  });

  it('reports every statement with its line', () => {
    const { violations } = checkSql('SELECT 1;\n\nDROP TABLE a;\nTRUNCATE b;\n');
    expect(violations).toEqual([
      { rule: 'DROP TABLE', line: 3 },
      { rule: 'TRUNCATE', line: 4 },
    ]);
  });
});

describe('harmless statements', () => {
  it.each([
    'CREATE TABLE "T" ("id" TEXT NOT NULL);',
    'ALTER TABLE "T" ADD COLUMN "type" TEXT;',
    'ALTER TABLE "T" DROP CONSTRAINT "T_check";',
    'ALTER TABLE "T" ALTER COLUMN "c" DROP DEFAULT;',
    'ALTER TABLE "T" ALTER COLUMN "c" DROP NOT NULL;',
    'ALTER TABLE "T" ALTER COLUMN "type" SET DEFAULT 1;',
    'DROP INDEX "T_c_idx";',
    'ALTER TYPE "OrderStatus" ADD VALUE \'SHIPPED\';',
    // Words inside names, comments and strings are not statements.
    'CREATE INDEX "rename_truncate_idx" ON "T" ("renamedAt");',
    'ALTER TABLE "T" ADD COLUMN "RENAME TO" TEXT;',
    '-- DROP TABLE "T";\nSELECT 1;',
    '/* TRUNCATE t;\n /* nested */ DROP TABLE t; */ SELECT 1;',
    "INSERT INTO t VALUES ('DROP TABLE x; -- not a comment', E'it\\'s TRUNCATE');",
  ])('allows %s', (sql) => {
    expect(rules(sql)).toEqual([]);
  });

  it('is not fooled by a quote inside a comment', () => {
    expect(rules("-- don't\nDROP TABLE t;")).toEqual(['DROP TABLE']);
  });
});

describe('the contract-approved marker', () => {
  it('records the reason', () => {
    const result = checkSql('-- contract-approved: no release reads it any more\nDROP TABLE t;');
    expect(result.approval).toBe('no release reads it any more');
    expect(result.violations).toHaveLength(1);
  });

  it.each([
    ['without a reason', '-- contract-approved:\nDROP TABLE t;'],
    ['with only spaces', '-- contract-approved:    \nDROP TABLE t;'],
    ['inside a string', "SELECT '-- contract-approved: nope';\nDROP TABLE t;"],
    ['inside a block comment', '/* -- contract-approved: nope */\nDROP TABLE t;'],
  ])('does not count %s', (_name, sql) => {
    expect(checkSql(sql).approval).toBeUndefined();
  });
});

describe('the command', () => {
  let dir;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function migrations(files) {
    dir = await mkdtemp(join(tmpdir(), 'migrations-'));
    await writeFile(join(dir, 'migration_lock.toml'), 'provider = "postgresql"\n');
    for (const [name, sql] of Object.entries(files)) {
      await mkdir(join(dir, name));
      await writeFile(join(dir, name, 'migration.sql'), sql);
    }
    return dir;
  }

  async function run(...args) {
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [SCRIPT, ...args]);
      return { code: 0, output: stdout + stderr };
    } catch (error) {
      return { code: error.code, output: error.stdout + error.stderr };
    }
  }

  it('passes the migrations of this project (the default directory)', async () => {
    const { code, output } = await run();
    expect(output).toContain('no unapproved destructive statements');
    expect(code).toBe(0);
  });

  it('fails and names the file, the line and the rule', async () => {
    const path = await migrations({
      '1_ok': 'SELECT 1;',
      '2_bad': 'SELECT 1;\nDROP TABLE t;',
    });
    const { code, output } = await run(path);
    expect(code).toBe(1);
    expect(output).toContain('2_bad/migration.sql:2 DROP TABLE');
    expect(output).not.toContain('1_ok/');
  });

  it('passes an approved file and says why', async () => {
    const path = await migrations({ '1_drop': '-- contract-approved: unused\nDROP TABLE t;' });
    const { code, output } = await run(path);
    expect(code).toBe(0);
    expect(output).toContain('1_drop/migration.sql approved: unused');
  });

  it('approves one file only', async () => {
    const path = await migrations({
      '1_drop': '-- contract-approved: unused\nDROP TABLE a;',
      '2_drop': 'DROP TABLE b;',
    });
    expect((await run(path)).code).toBe(1);
  });

  it('fails when it finds no migrations: a wrong path must not look like success', async () => {
    expect((await run(await migrations({}))).code).toBe(1);
    expect((await run(join(dir, 'nope'))).code).toBe(1);
  });
});
