import { z } from 'zod';

// Injection token: a Symbol, because Config is a type and types do not exist at runtime.
export const CONFIG = Symbol('CONFIG');

// Compose and CI often define a variable and leave it empty: that means "not set".
const emptyAsUnset = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

const envSchema = z.object({
  PORT: z.coerce.number().int().default(3001),
  DATABASE_URL: z.string().min(1),
  // Tests give every test file its own Postgres schema; in production it stays unset (public).
  DATABASE_SCHEMA: z.string().optional(),
  // Pool size and transaction timeouts are explicit: Prisma defaults (2 s wait, 5 s run) make
  // a burst of parallel checkouts fail with P2028.
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  TX_MAX_WAIT_MS: z.coerce.number().int().positive().default(5_000),
  TX_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  JWT_SECRET: z.string().min(32),
  JWT_ISSUER: z.string().default('p2-ecommerce'),
  JWT_AUDIENCE: z.string().default('p2-api'),
  JWT_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  // OWASP: scrypt N=2^17, r=8, p=1. Tests lower N, otherwise every register costs ~130 MiB.
  SCRYPT_N: z.coerce
    .number()
    .int()
    .default(2 ** 17),
  // How long an unpaid order holds its stock, and how long an Idempotency-Key is remembered.
  ORDER_TTL_SECONDS: z.coerce.number().int().positive().default(1800),
  IDEMPOTENCY_TTL_SECONDS: z.coerce.number().int().positive().default(86_400),
  // Shared secret with the payment provider; the webhook signature is an HMAC with it.
  WEBHOOK_SECRET: z.string().min(16),
  WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),
  // The background job is switched off in tests, which call `reconcile()` themselves.
  RECONCILIATION_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // Upper bound: a longer delay overflows the Node timer, which then fires every millisecond.
  RECONCILIATION_INTERVAL_MS: emptyAsUnset(
    z.coerce.number().int().positive().max(2_147_483_647).default(60_000),
  ),
  LOG_LEVEL: emptyAsUnset(
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  ),
  // Prometheus metrics are served on their own port. Unset: no metrics server. 0: any free port.
  METRICS_PORT: emptyAsUnset(z.coerce.number().int().min(0).max(65_535).optional()),
  // The commit being run, reported by GET /version. The Dockerfile and the deploy job set GIT_SHA;
  // a build that Vercel makes from Git only has Vercel's own variable.
  GIT_SHA: emptyAsUnset(z.string().optional()),
  VERCEL_GIT_COMMIT_SHA: emptyAsUnset(z.string().optional()),
  // Set by Vercel itself (to "1").
  VERCEL: emptyAsUnset(z.string().optional()),
  // Vercel Cron sends it as a bearer token to GET /internal/reconcile. Unset: no such endpoint.
  CRON_SECRET: emptyAsUnset(z.string().min(16).optional()),
  // Optional first admin, created at startup when both are set (there is no endpoint for it).
  ADMIN_EMAIL: z.email().optional(),
  ADMIN_PASSWORD: z.string().min(8).max(128).optional(),
  PRICING: z.enum(['standard', 'percent-off']).default('standard'),
  PERCENT_OFF: z.coerce.number().int().min(0).max(100).default(10),
});

export type Config = ReturnType<typeof loadConfig>;

// Parsed once at startup: a bad value fails fast instead of surfacing in the middle of a request.
export function loadConfig(env: Record<string, string | undefined>) {
  const e = envSchema.parse(env);
  return {
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    databaseSchema: e.DATABASE_SCHEMA,
    dbPoolMax: e.DB_POOL_MAX,
    txMaxWaitMs: e.TX_MAX_WAIT_MS,
    txTimeoutMs: e.TX_TIMEOUT_MS,
    jwt: {
      secret: e.JWT_SECRET,
      issuer: e.JWT_ISSUER,
      audience: e.JWT_AUDIENCE,
      ttlSeconds: e.JWT_TTL_SECONDS,
    },
    scryptN: e.SCRYPT_N,
    orderTtlSeconds: e.ORDER_TTL_SECONDS,
    idempotencyTtlSeconds: e.IDEMPOTENCY_TTL_SECONDS,
    webhook: { secret: e.WEBHOOK_SECRET, toleranceSeconds: e.WEBHOOK_TOLERANCE_SECONDS },
    reconciliationEnabled: e.RECONCILIATION_ENABLED,
    reconciliationIntervalMs: e.RECONCILIATION_INTERVAL_MS,
    logLevel: e.LOG_LEVEL,
    metricsPort: e.METRICS_PORT,
    gitSha: e.GIT_SHA ?? e.VERCEL_GIT_COMMIT_SHA ?? 'dev',
    onVercel: e.VERCEL !== undefined,
    cronSecret: e.CRON_SECRET,
    admin:
      e.ADMIN_EMAIL && e.ADMIN_PASSWORD
        ? { email: e.ADMIN_EMAIL, password: e.ADMIN_PASSWORD }
        : null,
    pricing: { strategy: e.PRICING, percentOff: e.PERCENT_OFF },
  };
}
