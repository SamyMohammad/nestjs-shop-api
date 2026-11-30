# Deploying to Vercel

The `deploy` job of `.github/workflows/ci.yml` puts the API on Vercel (a NestJS function) with its
database on Neon. This page lists what the repository owner does once. Nothing here has been
tried against a real account: the steps follow the documentation of each service and the help of
Vercel CLI 68.0.0, and anything I could not confirm is marked **unverified**. Names of dashboard menus are from the documentation and may have moved.

Vercel builds the code itself. The Docker image that CI builds, scans and pushes to GitHub's
registry is a portable artifact and a quality gate; Vercel does not run it.

Never write a secret value into a file, an issue or a command line you keep. The commands below
make `gh` ask for each value.

## 1. Neon (the database)

1. Create a project at https://console.neon.tech in the region **AWS Europe (Frankfurt)**
   (`aws-eu-central-1`), next to the Vercel region `fra1`. Postgres 18 is the default version.
2. From the connection dialog take two connection strings:
   - **pooled** (the host contains `-pooler`): the runtime `DATABASE_URL`. End it with
     `?sslmode=verify-full`.
   - **direct** (no `-pooler`): `DIRECT_URL`, used by `prisma migrate`, which needs a session that
     a pooler in transaction mode cannot give.
3. Free plan limits (neon.com/pricing, checked 2026-11-30): 100 compute-hours and 1 GB per project
   per month; the database scales to zero after 5 minutes without queries, so the first request
   after a pause is slow.

The app opens its own pool on top of Neon's pooler. Neon's documentation warns against pooling twice;
how that plays out here is **unverified**. If connections run short, lower `DB_POOL_MAX` (default
10 per instance) in the Vercel project.

## 2. Vercel (the project)

1. Create an account (the Hobby plan is for personal, non-commercial use only). Whether a card is
   asked for is **unverified**.
2. Create the project **without connecting a Git repository**: `vercel.json` sets
   `git.deploymentEnabled: false`, and CI is the only thing that deploys. For example, from a clone
   of this repository, run `npx vercel@68.0.0 login` and then `npx vercel@68.0.0 link` and answer
   the questions (the exact prompts are **unverified**). `link` writes `.vercel/project.json`, which
   is not committed (`.gitignore`) and holds the two ids you need:
   - `orgId` becomes the secret `VERCEL_ORG_ID`,
   - `projectId` becomes the secret `VERCEL_PROJECT_ID`.

   The same ids are shown in the dashboard (the team's Settings, and the project's Settings).

3. Project settings:
   - **Node.js version**: 26.x (Settings, Build and Deployment).
   - **Function region**: Frankfurt (`fra1`) in Settings, Functions. `vercel.json` asks for `fra1`
     too, but whether `vercel deploy --prebuilt` applies the `regions` of `vercel.json` is
     **unverified**, so set it here as well.
4. Environment variables for the **Production** environment (Settings, Environment Variables):

   | Name                     | Value                                                                                  |
   | ------------------------ | -------------------------------------------------------------------------------------- |
   | `DATABASE_URL`           | the pooled Neon URL                                                                    |
   | `JWT_SECRET`             | at least 32 random characters                                                          |
   | `WEBHOOK_SECRET`         | at least 16 random characters (shared with the payment provider)                       |
   | `ADMIN_EMAIL`            | the address of the first admin                                                         |
   | `ADMIN_PASSWORD`         | at least 8 characters                                                                  |
   | `CRON_SECRET`            | at least 16 random characters; Vercel Cron sends it as `Authorization: Bearer <value>` |
   | `RECONCILIATION_ENABLED` | `false` (an in-process timer is unreliable on a function)                              |

   Random values: `node -e "console.log(require('node:crypto').randomBytes(36).toString('base64'))"`. `GIT_SHA` is set by the deploy job (`--env`). Leave
   `METRICS_PORT` and `OTEL_EXPORTER_OTLP_ENDPOINT` unset: Prometheus, Grafana and Jaeger exist
   only in the local compose stack. `PORT` is set by Vercel.

5. **Token**: Account Settings, Tokens, create one limited to the team. It becomes the secret
   `VERCEL_TOKEN`. (Vercel offers no OIDC for deploying a project, so a token is needed.)
6. **Protection bypass**: Project, Settings, Deployment Protection, "Protection Bypass for
   Automation": create the secret. It becomes `VERCEL_AUTOMATION_BYPASS_SECRET`. The staged
   deployment has a protected URL, and the smoke test sends this secret in the header
   `x-vercel-protection-bypass`. (The production domain is not behind Standard protection, per the
   Vercel documentation.)

## 3. GitHub (the repository)

1. Settings, Environments, create **production**. You may add required reviewers and limit it to
   the `main` branch. Public repositories can use environment protection on the free plan.
2. Secrets of that environment. Each command prompts for the value; paste it there:

   ```sh
   gh secret set DIRECT_URL --env production
   gh secret set VERCEL_TOKEN --env production
   gh secret set VERCEL_ORG_ID --env production
   gh secret set VERCEL_PROJECT_ID --env production
   gh secret set VERCEL_AUTOMATION_BYPASS_SECRET --env production
   ```

3. Variables, **repository level** (not the environment's):

   ```sh
   gh variable set APP_URL --body 'https://<your production domain>'
   gh variable set DEPLOY_ENABLED --body true
   ```

   They are repository variables because a job's `if:` condition is evaluated before the job reaches
   its environment. Whether it could read an environment variable is **unverified**; a repository
   variable works either way. Without `DEPLOY_ENABLED=true` the job is skipped, which is what a
   fresh fork should do.

4. The first publish creates the package `ghcr.io/<owner>/<repo>`. Check its visibility under the
   repository's Packages and make it public if others should be able to pull it (Vercel does not
   need it). The default visibility is **unverified**.

## 4. What a deployment does

On a push to `main` (or "Run workflow" on `main`), when the earlier jobs are green and
`DEPLOY_ENABLED` is `true`:

1. checks that every secret and `APP_URL` exist and names the missing ones;
2. `prisma migrate deploy` against `DIRECT_URL`;
3. `vercel pull`, `vercel build --prod`, then `vercel deploy --prebuilt --prod --skip-domain
--env GIT_SHA=<commit>`, which creates the deployment without giving it the production domain;
4. `scripts/smoke.mjs` against that deployment: `/version` must report the commit, `/readyz` must be
   200, `GET /products` must return a list. It waits up to 10 minutes, for cold starts. If this fails,
   nothing is promoted and production keeps serving the previous version;
5. `vercel promote <deployment>`, then the same smoke test against `APP_URL`.

Whether `--env` reaches a prebuilt deployment at run time is **unverified**: if it does not,
`/version` answers `dev` and the staged smoke test fails, so a wrong deployment is never promoted.

Migrations run before the new code is live, so every migration has to be safe for the version that
is still running (`npm run check-migrations` rejects the ones that are not).

## 5. Limits to know (Hobby plan, checked 2026-11-30)

- Personal, non-commercial use only.
- Cron jobs: once a day, on a ±59 minute schedule, production only, no retries; a run can be missed or
  doubled. `vercel.json` has one, at 03:00 UTC, calling `GET /internal/reconcile`.
- Runtime logs are kept for 1 hour. There are no log drains.
- 4 active CPU hours, 1 million invocations and 100 GB of transfer a month. Functions stop after at
  most 300 s; a request body can be 4.5 MB.
- A function gets 500 ms between SIGTERM and being stopped.
- Rollback goes only to the immediately previous deployment.

## 6. Rolling back

- Actions, **Rollback**, "Run workflow" on `main`. Give the URL of the deployment to restore (the
  previous production deployment, from Vercel's Deployments page). The workflow runs
  `vercel rollback <url>` and then the smoke test against `APP_URL` (any commit is accepted, as an
  older one is expected). It never touches the database.
- Or use Instant Rollback in the Vercel dashboard.
- The workflow's `--scope <team id>` argument on `vercel rollback` and `vercel promote` is
  **unverified** for personal accounts whose id is not a team id: the CLI needs to know the team of
  the deployment, and I could not test it without logging in.
- After a rollback the previous code runs against the newer schema. That is why migrations only
  add. Fix forward with a new commit once the cause is known; see [RUNBOOK.md](RUNBOOK.md).
