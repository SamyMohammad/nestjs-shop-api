# Runbook

What to check and do when something is wrong. Locally, the alerts are those of
`observability/prometheus/alerts.yml` (shown at http://127.0.0.1:9090/alerts; compose has no
Alertmanager). In production there is no Prometheus and no alerting: you find out from a failed
workflow run, from the smoke test, or from a user. Production logs live for 1 hour on the Vercel
Hobby plan, so look quickly.

## First look

```sh
curl -s "$APP_URL/version"      # which commit is running
curl -si "$APP_URL/readyz"      # 200 ok, or 503: the database cannot be reached
curl -si "$APP_URL/healthz"     # 200 as long as the process answers; it checks nothing else
```

`/readyz` returns no reason, on purpose. The reason is in the log of the instance.

## Alerts

### TargetDown (local stack)

Prometheus could not scrape `app:9464` for a minute.

1. `docker compose ps`: is `app` running and healthy? `docker compose logs app --tail 100`.
2. A crash at startup is logged as `failed to start` (JSON, level 60) with the error: a missing or
   short `JWT_SECRET` or `WEBHOOK_SECRET`, an unreachable `DATABASE_URL`.
3. The `migrate` service must have exited with code 0 (`docker compose ps -a`).

### HighErrorRatio

More than 5% of requests ended in a 5xx over 5 minutes, with at least 0.1 request per second.

1. Dashboard panel "Errors by status" and the `route` label say where.
2. Log lines of level `error` carry the error and the `reqId`; the same id is the `x-request-id`
   response header. Search the log for it. With tracing on, `trace_id` leads to the trace in Jaeger.
3. 503 on `/orders/checkout` means the payment provider failed; the order was cancelled and the stock
   and cart were restored. 503 on `/readyz` is the database.
4. If the first 5xx came with a deployment, roll back (see below), then investigate.

### HighLatencyP95

The 95th percentile is above 1 s for 5 minutes. Check the p95 panel by route, then the database:
on Neon a database that has scaled to zero needs a moment for the first query. Event loop lag and
memory panels show a saturated or leaking process. A slow `/orders/checkout` under load is expected
to queue on stock rows (`TX_MAX_WAIT_MS`, `DB_POOL_MAX`).

## A deployment failed

- The **smoke test of the staged deployment** failed: nothing was promoted. Read the message of
  `scripts/smoke.mjs` in the job log: wrong commit (`GET /version ... expected commit X, got Y`),
  `status 401` or `403` (the bypass secret is wrong or missing: "deployment protection?"), `status
503` on `/readyz` (the database cannot be reached from Vercel: check `DATABASE_URL`), or a
  timeout. Production still runs the previous version. The migration of that run has been applied
  already, which is safe because migrations only add.
- The smoke test of **production after the promotion** failed: production runs the new code and it is
  not healthy. Run the **Rollback** workflow (see docs/DEPLOY.md), then fix forward.
- Vercel runtime logs: the dashboard, Logs, within the hour.

## Rolling back

Actions, Rollback, "Run workflow" on `main`, with the URL of the previous production deployment.
It does not touch the database. Check `/version`, which now reports the older commit.

## A migration failed

`prisma migrate deploy` stops with `P3018`, and every later deploy stops with `P3009` until the
failed migration is resolved. A migration file is not one transaction: statements before the
failing one stay applied (details and observed output: [migration-spikes.md](migration-spikes.md)).

1. Read the error and look at the real state of the database (`\d "TableName"`, `pg_index.indisvalid`
   for indexes). The `steps` column of `_prisma_migrations` does not say that nothing happened.
2. Undo whatever the failed migration left behind. A failed `CREATE INDEX CONCURRENTLY` leaves an
   `INVALID` index: `DROP INDEX CONCURRENTLY IF EXISTS <name>;`.
3. `npx prisma migrate resolve --rolled-back <migration_name>` with `DIRECT_URL` set to the direct
   connection (only that variable, in your shell, not in a file).
4. Fix the migration in a new commit (edit the file: it is not applied yet) and deploy again. If it
   failed on a lock timeout, wait for a quiet moment and deploy again after step 3.
5. If you applied the change by hand instead, `migrate resolve --applied <name>`.

There is no automatic way back for a migration: a migration that must go is a new migration, and a
destructive one needs `-- contract-approved: <reason>` and a release in which nothing reads the
column any more.

## Orders that do not expire

Unpaid orders hold their stock until `reconcile()` runs. Locally it runs every
`RECONCILIATION_INTERVAL_MS`. On Vercel the cron calls `GET /internal/reconcile` once a day, and the
Hobby plan may skip or double a run. To run it now (the secret is read from the environment, not
typed into the command):

```sh
curl -s -H "Authorization: Bearer $CRON_SECRET" "$APP_URL/internal/reconcile"
# {"expired":3,"fixed":0}
```

Running it twice is harmless. It settles at most 200 orders per call; call it again for the rest.

**Known limitation:** the in-memory fake payment gateway rejects a payment reference that this
instance did not create, so after a restart or on another instance `reconcile` logs
`order <id> skipped` and leaves that order `PENDING_PAYMENT` with its stock reserved, run after run.
Those orders count against the 200 of a batch, so many of them hide newer orders. A webhook or a
cancel by the customer (`POST /orders/:id/cancel`) still settles an order. The fix is a gateway
adapter that can look up any payment; until then, the stuck ones can be cancelled by their owners
or, as a last resort, by an administrator in the database.

## Local observability does not show a trace

Grafana's trace search returns 404 against Jaeger 2.23.0: use the Jaeger UI at
http://127.0.0.1:16686. Opening a trace by id in Grafana works.
