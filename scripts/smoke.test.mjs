import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { smoke } from './smoke.mjs';

const SCRIPT = fileURLToPath(new URL('./smoke.mjs', import.meta.url));
const SHA = 'a'.repeat(40);
const OLD_SHA = 'b'.repeat(40);
const BYPASS = 'fake-bypass-value-for-tests';
// How long a check that has to fail keeps trying.
const GIVE_UP_MS = 2_000;

const json = (status, body) => ({ status, body: JSON.stringify(body) });
const healthy = {
  '/version': () => json(200, { sha: SHA }),
  '/readyz': () => json(200, { status: 'ok' }),
  '/products': () => json(200, []),
};

const servers = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// A fake deployment. `routes` maps a path to a function of the hit number (1, 2, ...) that
// returns the response, or nothing to leave the request hanging.
async function fakeApp(routes = {}) {
  const table = { ...healthy, ...routes };
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, path: req.url, headers: req.headers });
    const hit = requests.filter((r) => r.path === req.url).length;
    const route = table[req.url];
    const reply = route ? route(hit) : json(404, {});
    if (reply) res.writeHead(reply.status, reply.headers).end(reply.body);
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

// Runs the check and collects everything it says, failure included.
async function run(options) {
  const lines = [];
  let error;
  try {
    await smoke({
      expectedSha: SHA,
      // Plenty: a check that succeeds returns at once, however slow the machine is.
      timeoutMs: 30_000,
      intervalMs: 10,
      log: (line) => lines.push(line),
      ...options,
    });
  } catch (caught) {
    error = caught;
  }
  return { error, output: [...lines, error?.message ?? ''].join('\n') };
}

// For a check that has to fail: it uses up the whole deadline, so a shorter one.
const runToFailure = (options) => run({ timeoutMs: GIVE_UP_MS, ...options });

// The first `fetch` of a process loads the client, which must not count against a deadline.
beforeAll(async () => {
  await fetch('http://127.0.0.1:1').catch(() => {});
});

describe('a healthy deployment', () => {
  it('checks the version, readiness and one read-only request, in that order', async () => {
    const app = await fakeApp();
    const { error } = await run({ baseUrl: app.url });
    expect(error).toBeUndefined();
    expect(app.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /version',
      'GET /readyz',
      'GET /products',
    ]);
  });

  it('accepts a base URL with a trailing slash', async () => {
    const app = await fakeApp();
    const { error } = await run({ baseUrl: `${app.url}/` });
    expect(error).toBeUndefined();
    expect(app.requests[0].path).toBe('/version');
  });

  it('does not ask for the version when any commit will do (rollback)', async () => {
    const app = await fakeApp({ '/version': () => json(200, { sha: OLD_SHA }) });
    const { error } = await run({ baseUrl: app.url, expectedSha: 'any' });
    expect(error).toBeUndefined();
    expect(app.requests.map((r) => r.path)).toEqual(['/readyz', '/products']);
  });
});

describe('waiting', () => {
  it('keeps polling until the new commit answers', async () => {
    const app = await fakeApp({
      '/version': (hit) => json(200, { sha: hit < 3 ? OLD_SHA : SHA }),
    });
    const { error } = await run({ baseUrl: app.url });
    expect(error).toBeUndefined();
    expect(app.requests.filter((r) => r.path === '/version')).toHaveLength(3);
  });

  it('tolerates a cold start: errors first, then success', async () => {
    const app = await fakeApp({
      '/version': (hit) => (hit === 1 ? json(503, {}) : json(200, { sha: SHA })),
      '/readyz': (hit) => (hit === 1 ? json(503, {}) : json(200, { status: 'ok' })),
      '/products': (hit) => (hit === 1 ? json(500, {}) : json(200, [])),
    });
    const { error } = await run({ baseUrl: app.url });
    expect(error).toBeUndefined();
  });

  it('tries again when one request hangs', async () => {
    const app = await fakeApp({
      '/version': (hit) => (hit === 1 ? undefined : json(200, { sha: SHA })),
    });
    const { error } = await run({ baseUrl: app.url, requestTimeoutMs: 500 });
    expect(error).toBeUndefined();
  });
});

describe('failing', () => {
  it('names the expected and the last seen commit when the version stays wrong', async () => {
    const app = await fakeApp({ '/version': () => json(200, { sha: OLD_SHA }) });
    const { error } = await runToFailure({ baseUrl: app.url });
    expect(error.message).toContain('GET /version');
    expect(error.message).toContain(SHA);
    expect(error.message).toContain(OLD_SHA);
    // A deployment of another commit is not worth checking further.
    expect(app.requests.every((r) => r.path === '/version')).toBe(true);
  });

  it('gives up on a server that never answers', async () => {
    const app = await fakeApp({ '/version': () => undefined });
    const started = Date.now();
    const { error, output } = await run({ baseUrl: app.url, timeoutMs: 300 });
    // The only attempt was cut off by the deadline: it is still what gets reported.
    expect(error.message).toContain('GET /version');
    expect(error.message).toMatch(/timed out/);
    expect(output).not.toContain('retrying');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('gives up when nothing listens', async () => {
    // Port 1 is reserved and closed.
    const { error } = await run({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 200 });
    expect(error.message).toContain('GET /version');
  });

  // The last attempt gets only the time that is left: its timeout says nothing about the server.
  it('reports what the server said, not the attempt that the deadline cut off', async () => {
    // One answer, then silence: the second attempt is always the one the deadline stops.
    const app = await fakeApp({ '/readyz': (hit) => (hit === 1 ? json(503, {}) : undefined) });
    const { error, output } = await runToFailure({ baseUrl: app.url, expectedSha: 'any' });
    expect(app.requests).toHaveLength(2);
    expect(error.message).toContain('status 503');
    expect(output).not.toMatch(/timed out/);
  });

  it('fails when the app is not ready', async () => {
    const app = await fakeApp({ '/readyz': () => json(503, {}) });
    const { error } = await runToFailure({ baseUrl: app.url });
    expect(error.message).toContain('GET /readyz');
    expect(error.message).toContain('503');
    expect(app.requests.some((r) => r.path === '/products')).toBe(false);
  });

  it('fails when the read-only request does not return a list', async () => {
    const app = await fakeApp({ '/products': () => json(200, { not: 'a list' }) });
    const { error } = await runToFailure({ baseUrl: app.url });
    expect(error.message).toContain('GET /products');
    expect(error.message).toContain('not a list');
  });

  it('fails on a page that is not JSON, without printing it', async () => {
    const app = await fakeApp({ '/version': () => ({ status: 200, body: '<html>login</html>' }) });
    const { error, output } = await runToFailure({ baseUrl: app.url });
    expect(error.message).toContain('GET /version');
    expect(error.message).toContain('not JSON');
    expect(output).not.toContain('<html>');
  });

  it('does not print a strange version string: it would land in the CI log', async () => {
    const app = await fakeApp({
      '/version': () => json(200, { sha: '\n::error::made up by the server' }),
    });
    const { output } = await runToFailure({ baseUrl: app.url });
    expect(output).toContain('(unexpected value)');
    expect(output).not.toContain('::error::');
  });
});

describe('the protection bypass secret', () => {
  it('is sent with every request', async () => {
    const app = await fakeApp();
    await run({ baseUrl: app.url, bypassSecret: BYPASS });
    expect(app.requests).toHaveLength(3);
    for (const request of app.requests) {
      expect(request.headers['x-vercel-protection-bypass']).toBe(BYPASS);
    }
  });

  it('is not sent when there is none', async () => {
    const app = await fakeApp();
    await run({ baseUrl: app.url, bypassSecret: '' });
    expect(app.requests[0].headers).not.toHaveProperty('x-vercel-protection-bypass');
  });

  it('is never printed, on success or on failure', async () => {
    const good = await fakeApp();
    const bad = await fakeApp({
      '/version': () => json(401, { echo: BYPASS }),
    });
    const echo = await fakeApp({ '/version': () => json(200, { sha: BYPASS }) });
    for (const { url } of [good, bad, echo]) {
      const check = url === good.url ? run : runToFailure;
      const { output } = await check({ baseUrl: url, bypassSecret: BYPASS });
      expect(output).not.toContain(BYPASS);
    }
  });

  // `fetch` quotes an invalid header value in its error message.
  it('is rejected without being quoted when it cannot be a header value', async () => {
    const app = await fakeApp();
    const { error, output } = await run({ baseUrl: app.url, bypassSecret: `${BYPASS}\nsecond` });
    expect(error.message).toContain('VERCEL_AUTOMATION_BYPASS_SECRET');
    expect(output).not.toContain(BYPASS);
    expect(app.requests).toHaveLength(0);
  });

  it('does not follow a redirect, which could carry it to another host', async () => {
    const other = await fakeApp();
    const app = await fakeApp({
      '/version': () => ({ status: 307, headers: { location: `${other.url}/version` } }),
    });
    const { error } = await runToFailure({ baseUrl: app.url, bypassSecret: BYPASS });
    expect(error.message).toContain('307');
    expect(other.requests).toHaveLength(0);
  });

  it('is mentioned as a possible cause of a 401', async () => {
    const app = await fakeApp({ '/version': () => json(401, {}) });
    const { error } = await runToFailure({ baseUrl: app.url });
    expect(error.message).toContain('401');
    expect(error.message).toMatch(/protection/i);
  });
});

describe('the command', () => {
  const command = async (env) => {
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [SCRIPT], {
        // Only what the test sets: the caller's environment must not leak in.
        env: { PATH: process.env.PATH, ...env },
      });
      return { code: 0, output: stdout + stderr };
    } catch (error) {
      return { code: error.code, output: error.stdout + error.stderr };
    }
  };

  it('exits 0 and never prints the secret', async () => {
    const app = await fakeApp();
    const result = await command({
      SMOKE_URL: app.url,
      EXPECTED_SHA: SHA,
      VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS,
    });
    expect(result.code).toBe(0);
    expect(result.output).not.toContain(BYPASS);
    expect(app.requests[0].headers['x-vercel-protection-bypass']).toBe(BYPASS);
  });

  it('exits 1 on a wrong commit, within the configured timeout', async () => {
    const app = await fakeApp({ '/version': () => json(200, { sha: OLD_SHA }) });
    const result = await command({
      SMOKE_URL: app.url,
      EXPECTED_SHA: SHA,
      VERCEL_AUTOMATION_BYPASS_SECRET: BYPASS,
      // Counted inside the new process, whose first `fetch` has to load the client.
      SMOKE_TIMEOUT_MS: '5000',
      SMOKE_INTERVAL_MS: '20',
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(OLD_SHA);
    expect(result.output).not.toContain(BYPASS);
  });

  it.each([
    ['SMOKE_URL', { EXPECTED_SHA: SHA }],
    ['EXPECTED_SHA', { SMOKE_URL: 'http://127.0.0.1:1' }],
  ])('stops at once when %s is missing', async (name, env) => {
    const result = await command(env);
    expect(result.code).toBe(1);
    expect(result.output).toContain(name);
  });

  it.each([
    ['not a URL', 'example'],
    ['not http', 'ftp://example.test'],
    ['carrying a password', 'https://user:fake-pw@example.test'],
  ])('rejects a URL that is %s', async (_name, url) => {
    const result = await command({ SMOKE_URL: url, EXPECTED_SHA: SHA });
    expect(result.code).toBe(1);
    expect(result.output).toContain('SMOKE_URL');
    expect(result.output).not.toContain('fake-pw');
  });

  it('rejects a timeout that is not a positive number', async () => {
    const result = await command({
      SMOKE_URL: 'http://127.0.0.1:1',
      EXPECTED_SHA: SHA,
      SMOKE_TIMEOUT_MS: 'soon',
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain('SMOKE_TIMEOUT_MS');
  });
});
