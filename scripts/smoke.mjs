// Checks a running deployment from the outside: the expected commit answers, the app is ready, and
// one read-only API request works.
//
//   SMOKE_URL=https://... EXPECTED_SHA=<commit sha | any> node scripts/smoke.mjs
//
//   VERCEL_AUTOMATION_BYPASS_SECRET   sent as x-vercel-protection-bypass (protected deployments)
//   SMOKE_TIMEOUT_MS                  for the whole check, default 10 minutes
//   SMOKE_INTERVAL_MS                 pause between two attempts, default 5 s
//
// EXPECTED_SHA=any skips the version check: after a rollback the older commit is not known here.
import { pathToFileURL } from 'node:url';

const SECRET_NAME = 'VERCEL_AUTOMATION_BYPASS_SECRET';

// A short, plain value can be quoted in a log. Anything else a server sends cannot: a line that
// starts with `::` is a command to the GitHub runner.
const quote = (value) =>
  typeof value === 'string' && /^[\w.-]{1,64}$/.test(value) ? value : '(unexpected value)';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function smoke({
  baseUrl,
  expectedSha,
  bypassSecret,
  timeoutMs = 600_000,
  intervalMs = 5_000,
  // Generous: the first request starts a sleeping function and wakes a sleeping database.
  requestTimeoutMs = 30_000,
  log = console.log,
}) {
  // Checked here because `fetch` would quote the bad value in its error.
  if (bypassSecret && !/^[\x21-\x7e]+$/.test(bypassSecret)) {
    throw new Error(
      `${SECRET_NAME} contains whitespace or another character a header cannot carry`,
    );
  }
  const base = baseUrl.replace(/\/+$/, '');
  const headers = bypassSecret ? { 'x-vercel-protection-bypass': bypassSecret } : {};
  const deadline = Date.now() + timeoutMs;

  // One attempt: returns nothing on success, otherwise why it failed. `cutOff` marks a timeout that
  // came from the overall deadline: the request had less than its normal time.
  async function attempt(path, problemWith) {
    const remaining = deadline - Date.now();
    const limit = Math.max(1, Math.min(requestTimeoutMs, remaining));
    try {
      const response = await fetch(base + path, {
        headers,
        // A redirect would take the secret header along, wherever it points.
        redirect: 'manual',
        signal: AbortSignal.timeout(limit),
      });
      const text = await response.text();
      if (response.status !== 200) {
        const protection = [301, 302, 303, 307, 308, 401, 403].includes(response.status)
          ? ` (deployment protection? check ${SECRET_NAME})`
          : '';
        return { problem: `status ${response.status}${protection}` };
      }
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        return { problem: 'the response is not JSON' };
      }
      const problem = problemWith(body);
      return problem && { problem };
    } catch (error) {
      if (error.name === 'TimeoutError') {
        const cutOff = remaining < requestTimeoutMs;
        return { problem: `the request timed out after ${limit} ms`, cutOff };
      }
      // Only the code (ECONNREFUSED, ENOTFOUND, ...): messages can quote what was sent.
      return { problem: `the request failed (${quote(error.cause?.code ?? error.name)})` };
    }
  }

  async function check(path, problemWith) {
    let last;
    do {
      const failure = await attempt(path, problemWith);
      if (!failure) {
        log(`GET ${path}: ok`);
        return;
      }
      const { problem, cutOff } = failure;
      // Time is up. What an earlier attempt saw says more than this timeout, if there was one.
      if (cutOff) {
        last ??= problem;
        break;
      }
      // Say it once, not on every attempt.
      if (problem !== last) log(`GET ${path}: ${problem}, retrying`);
      last = problem;
      await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())));
    } while (Date.now() < deadline);
    throw new Error(`GET ${path} did not pass within ${timeoutMs} ms: ${last}`);
  }

  if (expectedSha !== 'any') {
    await check('/version', (body) => {
      if (body?.sha === expectedSha) return;
      const seen = body?.sha === bypassSecret ? '(unexpected value)' : quote(body?.sha);
      return `expected commit ${expectedSha}, got ${seen}`;
    });
  }
  await check('/readyz', () => undefined);
  await check('/products', (body) =>
    Array.isArray(body) ? undefined : 'the response is not a list',
  );
}

// The settings of the command, or an error that names the variable (never its value).
function fromEnv(env) {
  if (!env.SMOKE_URL) throw new Error('SMOKE_URL is not set: the base URL to check');
  let url;
  try {
    url = new URL(env.SMOKE_URL);
  } catch {
    throw new Error('SMOKE_URL is not a URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('SMOKE_URL must be an http(s) URL without a user name or password');
  }
  if (!env.EXPECTED_SHA) {
    throw new Error('EXPECTED_SHA is not set: the commit /version must report, or "any"');
  }
  const milliseconds = (name) => {
    if (!env[name]) return undefined;
    const value = Number(env[name]);
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error(`${name} must be a positive number of milliseconds`);
    }
    return value;
  };
  return {
    baseUrl: url.href,
    expectedSha: env.EXPECTED_SHA,
    bypassSecret: env[SECRET_NAME],
    timeoutMs: milliseconds('SMOKE_TIMEOUT_MS'),
    intervalMs: milliseconds('SMOKE_INTERVAL_MS'),
  };
}

// Run as a command, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = fromEnv(process.env);
    await smoke(options);
    console.log(`Smoke check passed: ${options.baseUrl}`);
  } catch (error) {
    console.error(`Smoke check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
