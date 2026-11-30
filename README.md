# nestjs-shop-api

An e-commerce HTTP API on NestJS 12, Prisma 7.10 and Postgres 18: authentication, a product catalog
and cart, checkout with atomic stock reservation, idempotency keys, signed payment webhooks and an
order reconciliation job. It ships with structured logs, traces, Prometheus metrics, a CI pipeline
and a deployment to Vercel.

The payment provider is **simulated**: an in-memory fake with Stripe-like behaviour. No real money
moves, and the fake has limits that matter in production (see [Known limitations](#known-limitations)).

## Run it locally

You need Node 26 (`.node-version`), Docker with Compose, and `curl` for the requests below.

### The whole stack in Docker

```sh
npm run stack:up        # docker compose up -d --build --wait
npm run stack:down      # stops everything and deletes the volumes
```

| Service    | URL                                     | Notes                                          |
| ---------- | --------------------------------------- | ---------------------------------------------- |
| API        | http://127.0.0.1:3005                   | `GET /healthz`, `/readyz`, `/version`          |
| Postgres   | `postgres://app:app@127.0.0.1:5439/app` | throwaway dev database                         |
| Prometheus | http://127.0.0.1:9090                   | targets, rules, `/alerts`                      |
| Grafana    | http://127.0.0.1:3006                   | `dev-only-admin` / `dev-only-grafana-password` |
| Jaeger UI  | http://127.0.0.1:16686                  | traces                                         |

Every port listens on `127.0.0.1` only. The metrics endpoint (port 9464) and the trace receiver
(OTLP, 4318) are reachable inside the compose network only. All passwords in `compose.yaml` are fake
values for local use.

A first request flow (the admin is created from `ADMIN_EMAIL` and `ADMIN_PASSWORD` at startup):

```sh
base=http://127.0.0.1:3005
field() { node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).$1"; }   # reads JSON on stdin
token=$(curl -s "$base/auth/login" -H 'Content-Type: application/json'   -d '{"email":"admin@shop.local","password":"dev-only-admin-password"}' | field accessToken)
product=$(curl -s "$base/products" -H 'Content-Type: application/json' -H "Authorization: Bearer $token"   -d '{"sku":"MUG-1","name":"Mug","priceCents":1200,"currency":"USD","stock":10}' | field id)
curl -s "$base/cart/items" -H 'Content-Type: application/json' -H "Authorization: Bearer $token"   -d "{\"productId\":\"$product\",\"qty\":2}"
curl -s "$base/orders/checkout" -X POST -H 'Content-Type: application/json'   -H "Authorization: Bearer $token" -H "Idempotency-Key: $(node -p 'crypto.randomUUID()')" -d '{}'
```

### The API on your machine, the database in Docker

```sh
npm install
docker compose up -d --wait postgres      # Postgres on 127.0.0.1:5439
npm run migrate:deploy                    # applies prisma/migrations
cp .env.example .env
npm run build
node --env-file=.env --require ./dist/tracing.js dist/main.js     # or: npm run dev (needs the variables in the environment)
```

The app reads `process.env` only; Node's `--env-file` is what loads `.env`. Without a
`DATABASE_URL` or `DIRECT_URL`, the Prisma CLI falls back to the compose database above.

### Checks

```sh
npx prettier --check .
npm run lint
npm run typecheck
npm test                  # starts a Postgres through Testcontainers: Docker must be running
npm run build
npm run check-migrations  # destructive SQL in a migration needs "-- contract-approved: <reason>"
npm run check-drift       # needs a migrated database: prisma/schema.prisma vs the migrations
```

Each test file gets its own Postgres schema in one shared container, a fake clock and a fake payment
gateway. Prisma's `migrate deploy` is not used by the tests: `test/helpers.ts` applies the
migration SQL files itself.

## What the API does

| Area       | Routes                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| Auth       | `POST /auth/register`, `POST /auth/login`, `GET /auth/me`                                                      |
| Catalog    | `GET /products`, `GET /products/:id`; `POST`/`PATCH` for admins                                                |
| Cart       | `/cart` and `/cart/items`                                                                                      |
| Orders     | `POST /orders/checkout` (needs `Idempotency-Key`), `GET /orders`, `GET /orders/:id`, `POST /orders/:id/cancel` |
| Webhooks   | `POST /webhooks/payments`, signed with `Stripe-Signature: t=<unix>,v1=<hmac>`                                  |
| Operations | `GET /healthz` (liveness), `GET /readyz` (readiness, checks the database), `GET /version`                      |
| Cron       | `GET /internal/reconcile`, `Authorization: Bearer <CRON_SECRET>`; 404 when `CRON_SECRET` is unset              |

Errors are `application/problem+json` (RFC 9457). Money is an integer number of cents.

## Observability

- **Logs**: JSON on stdout (pino). Every request gets an `x-request-id` (the caller's is kept only
  if it matches `^[A-Za-z0-9._-]{1,64}$`). Authorization, cookies, the webhook signature and the
  idempotency key are redacted, request bodies and query strings are not logged, and `/healthz` and
  `/readyz` are not logged at all. A line written inside a trace carries `trace_id` and `span_id`.
  `LOG_LEVEL` sets the level.
- **Traces**: OpenTelemetry starts only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set (it is, in
  compose). HTTP, Express and Prisma spans go to Jaeger. Open http://127.0.0.1:16686 and pick
  the `nestjs-shop-api` service.
- **Metrics**: served on `METRICS_PORT` (unset: off), never on the public port. Process metrics,
  `http_request_duration_seconds{method,route,status_code}` (`route` is the route template, or
  `unmatched`) and `checkout_total{outcome}`.
- **Dashboard**: Grafana has a provisioned `nestjs-shop-api` dashboard (rate, errors, p95 by route,
  checkout outcomes, event loop lag, memory) and the Prometheus and Jaeger data sources.
- **Alerts** (`observability/prometheus/alerts.yml`): `TargetDown`, `HighErrorRatio`,
  `HighLatencyP95`. They have unit tests (`alerts.test.yml`). Compose runs no Alertmanager: look at
  http://127.0.0.1:9090/alerts.

On Vercel none of this runs: `METRICS_PORT` and `OTEL_EXPORTER_OTLP_ENDPOINT` stay unset there, so
Prometheus, Grafana and Jaeger exist only in the local compose stack. Production has the JSON logs
(Vercel keeps runtime logs for one hour on the Hobby plan).

## Configuration

All settings are environment variables, validated once at startup (`src/config/config.ts`).
`.env.example` lists the common ones.

| Variable                                               | Meaning                                                                   |
| ------------------------------------------------------ | ------------------------------------------------------------------------- |
| `DATABASE_URL`                                         | Required. Runtime connection (a pooled URL on Neon)                       |
| `DIRECT_URL`                                           | Used by `prisma migrate` before `DATABASE_URL`: a direct connection       |
| `JWT_SECRET`, `WEBHOOK_SECRET`                         | Required, at least 32 and 16 characters                                   |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`                        | Create the first admin at startup if both are set                         |
| `CRON_SECRET`                                          | At least 16 characters. Enables `GET /internal/reconcile`                 |
| `RECONCILIATION_ENABLED`, `RECONCILIATION_INTERVAL_MS` | The in-process timer (default on, 60000 ms). Off on Vercel                |
| `ORDER_TTL_SECONDS`                                    | How long an unpaid order holds its stock (default 1800)                   |
| `PORT`                                                 | Default 3001                                                              |
| `LOG_LEVEL`, `METRICS_PORT`, `OTEL_*`                  | Observability, see above                                                  |
| `GIT_SHA`                                              | Reported by `/version`; falls back to `VERCEL_GIT_COMMIT_SHA`, then `dev` |

## Pipeline

`.github/workflows/ci.yml` runs on pushes to `main`, pull requests and by hand:

1. **quality**: `npm ci`, Prettier, ESLint, TypeScript, tests (Testcontainers), build.
2. **workflow-lint**: actionlint (with shellcheck) over the workflows, `promtool check` and
   `promtool test` over the alert rules.
3. **migrations**: a Postgres service container; `check-migrations`; `migrate deploy` on an empty
   database; `check-drift`.
4. **image** (needs 1 to 3): builds the Docker image, starts it next to a throwaway database,
   migrates it and runs `scripts/smoke.mjs` against it (`/version` must equal the commit,
   `/readyz`, one read-only request), then scans it with Trivy (CRITICAL and HIGH findings that
   have a fix fail the build).
5. **publish** (main only; the only job with `packages: write`): pushes the image to GitHub's
   container registry as `ghcr.io/<owner>/<repo>:sha-<commit>` and `:main`, with provenance and an
   SBOM.
6. **deploy** (main only, and only when the repository variable `DEPLOY_ENABLED` is `true`):
   applies the migrations to the production database, builds with the Vercel CLI, deploys the
   build **without** the production domain, smoke-tests that deployment, promotes it and smoke-tests
   the public address again. A deployment that fails its smoke test is never promoted.

`.github/workflows/rollback.yml` points production back at an earlier deployment (started by hand).

Every third-party action is pinned to a commit SHA with its release in a comment, the workflow token
is read-only except where a job needs more, and nothing from an event is interpolated into a shell
script. Dependabot opens weekly, grouped pull requests for the actions, the npm packages and the
Dockerfile.

Vercel runs its **own build** of the code. The Docker image is built, tested, scanned and stored,
but Vercel does not run it. Setting up the deployment is described in [docs/DEPLOY.md](docs/DEPLOY.md)
and operating it in [docs/RUNBOOK.md](docs/RUNBOOK.md). What `migrate` does in awkward cases was
tried out in [docs/migration-spikes.md](docs/migration-spikes.md).

## Known limitations

- **The fake payment gateway forgets.** `FakeStripeAdapter` keeps its payments in a `Map` in memory
  and `getPayment` rejects a reference it did not create itself. `reconcile()` asks the gateway
  before it looks at the deadline of an order, catches the rejection, logs a warning
  (`order <id> skipped`) and moves on. So after a restart, or on another instance, an order whose
  payment was created elsewhere stays `PENDING_PAYMENT` with its stock reserved and **never expires**
  (a payment webhook or a cancel by the customer still settles it). The batch is the 200 oldest
  matching orders, so enough of these stuck orders fill every batch and newer orders are no longer
  reached. On Vercel, where instances come and go, this applies to most orders. A real gateway
  adapter that can look up any payment would remove it.
- **Expiry is slow on Vercel.** The Hobby plan runs a cron job once a day, at an unpredictable
  minute within the hour, without retries, and it may be skipped or run twice. Each run settles at
  most 200 orders. An unpaid order can therefore hold its stock for about a day, however short
  `ORDER_TTL_SECONDS` is.
- **Grafana cannot search traces.** Against Jaeger 2.23.0 the trace search of the Grafana data
  source returns 404. The data source health check, the list of services and opening a trace by id
  work; to search, use the Jaeger UI at http://127.0.0.1:16686.
- **Not verified on a real Vercel project:** how the NestJS 12 app and the raw request body of the
  webhook behave there, and whether `deploy --prebuilt` applies the `regions` of `vercel.json`
  (docs/DEPLOY.md tells you to set the region in the project settings as well). CI has run on
  GitHub up to publishing the image; the deploy job and the rollback workflow have never run.
- The Hobby plan is for personal, non-commercial use only.
