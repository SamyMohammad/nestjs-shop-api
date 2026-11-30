# Migration spikes

What `prisma migrate` really does, observed on 2026-11-30 with Prisma 7.10.1 against
`postgres:18` in a throwaway container. The spike migrations lived outside this repository (their
own config file, passed with `--config`) and are not part of it. Table `t (id, c)` holds 1000 rows
with only 100 distinct values of `c`. Output is trimmed.

## Summary

| Question                                                 | Observed                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------- |
| `CREATE INDEX CONCURRENTLY` alone in a file              | works, index valid                                            |
| ... followed by a second statement                       | works                                                         |
| ... preceded by `SET lock_timeout`                       | works                                                         |
| Is a migration file one transaction?                     | **No.** Statements before the failing one stay applied        |
| ... with explicit `BEGIN` / `COMMIT`                     | atomic, but the real error message is lost                    |
| Failed migration                                         | every later deploy stops with `P3009` until `migrate resolve` |
| Failed `CONCURRENTLY` build                              | leaves an `INVALID` index that must be dropped by hand        |
| Does `SET lock_timeout` stay for the following migration | **Yes**, for the rest of that `migrate deploy` run            |

## `CREATE INDEX CONCURRENTLY`

All three variants ended with `All migrations have been successfully applied.` and
`pg_index.indisvalid = t`:

```sql
-- A
CREATE INDEX CONCURRENTLY t_c_idx ON t (c);
-- B
CREATE INDEX CONCURRENTLY t_c_idx ON t (c);
ANALYZE t;
-- B2
SET lock_timeout = '5s';
CREATE INDEX CONCURRENTLY t_c_idx ON t (c);
```

Why B works, although Postgres refuses `CONCURRENTLY` inside a transaction: the server log
(`log_statement = all`) shows that Prisma sends the statements one by one.

```text
LOG:  statement: CREATE INDEX CONCURRENTLY t_c_idx ON t (c);
LOG:  statement:
        ANALYZE t;
```

This is behaviour of this version, not a documented guarantee. Keeping a concurrent index alone in
its own migration is still the safer habit.

## No transaction around a migration

```sql
ALTER TABLE t ADD COLUMN first_step int;
ALTER TABLE t ADD COLUMN c int; -- fails: the column exists
```

```text
Error: P3018
Database error code: 42701
ERROR: column "c" of relation "t" already exists

 column_name        migration_name | finished | rolled_back | steps
 id                 1_table        | t        | f           |     1
 c                  2_two          | f        | f           |     0
 first_step   <- stayed
```

`steps = 0` does **not** mean that nothing happened. Check the database before choosing
`--rolled-back` or `--applied`.

With `BEGIN;` ... `COMMIT;` around the same two statements `first_step` was not created, but the
deploy reported only `current transaction is aborted, commands ignored until end of transaction
block`; the cause was visible in the Postgres log only.

## Failed migration, recovery

`CREATE UNIQUE INDEX CONCURRENTLY t_c_key ON t (c);` on duplicate values:

```text
$ prisma migrate deploy
Error: P3018 ... Database error code: 23505
ERROR: could not create unique index "t_c_key"

  index  | valid
 t_c_key | f          <- left behind

$ prisma migrate status                                   (exit 1)
Following migration have failed:
2_unique

$ prisma migrate deploy                                   (exit 1)
Error: P3009
migrate found failed migrations in the target database, new migrations will not be applied.

$ prisma migrate resolve --rolled-back 2_unique
Migration 2_unique marked as rolled back.
```

`resolve` only edits the history table. Redeploying the fixed file (no longer `UNIQUE`) while the
invalid index was still there failed again:

```text
Error: P3018 ... Database error code: 42P07
ERROR: relation "t_c_key" already exists
```

What worked: `resolve --rolled-back` once more, `DROP INDEX CONCURRENTLY IF EXISTS t_c_key;`,
`migrate deploy`. Afterwards the index was valid, `migrate status` said
`Database schema is up to date!`, and `_prisma_migrations` kept both rolled-back attempts next to
the successful one.

## Lock timeout

The style of `20261130000000_order_line_order_id_index`, with `lock_timeout = '1s'` while another
transaction held a write lock on the table:

```text
$ prisma migrate deploy                                   (exit 1)
Error: P3018 ... Database error code: 55P03
ERROR: canceling statement due to lock timeout

$ prisma migrate resolve --rolled-back 2_idx
(the other transaction ends)
$ prisma migrate deploy
All migrations have been successfully applied.
```

No index was left behind, so the recovery is: wait for a quieter moment, resolve, deploy again.

The next migration of the same run read `current_setting('lock_timeout')` as `1s`: the setting
belongs to the session. A later migration that needs another limit has to set it itself.

## Drift check

`npm run check-drift` compares a migrated database with `prisma/schema.prisma`
(`migrate diff --from-config-datasource --to-schema ... --exit-code`, no shadow database needed).

- Freshly migrated database: `No difference detected.`, exit 0.
- Same database against a schema without the new `@@index`: `Removed index on columns (orderId)`,
  exit 2.
- The hand-written `CHECK` constraints are not reported: Prisma does not compare them, so this check
  cannot notice if one goes missing. The tests in `src/prisma/schema.test.ts` cover some of them.
