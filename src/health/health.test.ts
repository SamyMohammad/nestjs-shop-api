import { BeforeApplicationShutdown, Controller, Get, Injectable, Module } from '@nestjs/common';
import { Agent, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { PrismaService } from '../prisma/prisma.service';

describe('health and version', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('/healthz is liveness: it answers 200 without touching the database', async () => {
    const down = () => Promise.reject(new Error('db down')) as never;
    const spies = [
      vi.spyOn(t.prisma, '$queryRaw').mockImplementation(down),
      vi.spyOn(t.prisma, '$queryRawUnsafe').mockImplementation(down),
    ];
    const res = await request(t.http).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it('/readyz is 200 when the database answers', async () => {
    const res = await request(t.http).get('/readyz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('/readyz is 503 when the ping hangs, instead of hanging too', async () => {
    const spy = vi
      .spyOn(t.prisma, '$queryRawUnsafe')
      .mockImplementation(() => new Promise(() => {}) as never);
    const started = Date.now();
    const res = await request(t.http).get('/readyz');
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('/version is "dev" without GIT_SHA', async () => {
    const res = await request(t.http).get('/version');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sha: 'dev' });
  });
});

describe('build identity', () => {
  it('/version reports GIT_SHA', async () => {
    const t = await createTestApp({ env: { GIT_SHA: '0123abc' } });
    try {
      expect((await request(t.http).get('/version')).body).toEqual({ sha: '0123abc' });
    } finally {
      await t.close();
    }
  });
});

describe('database down', () => {
  it('/readyz is 503 without leaking the connection string, /healthz stays 200', async () => {
    const t = await createTestApp({
      // Nothing listens on port 1.
      env: { DATABASE_URL: 'postgres://dbuser:dbpassword-secret@127.0.0.1:1/shopdb' },
    });
    try {
      const res = await request(t.http).get('/readyz');
      expect(res.status).toBe(503);
      expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
      for (const leak of ['dbuser', 'dbpassword-secret', '127.0.0.1', 'shopdb', 'ECONNREFUSED']) {
        expect(res.text).not.toContain(leak);
      }
      expect((await request(t.http).get('/healthz')).status).toBe(200);
    } finally {
      await t.close();
    }
  });
});

// A promise the test resolves by hand.
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

// GET over a keep-alive connection, like a load balancer would.
function keepAliveGet(port: number, path: string, agent: Agent) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    get({ host: '127.0.0.1', port, path, agent }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    }).on('error', reject);
  });
}

describe('shutdown', () => {
  const entered = gate();
  const release = gate();

  @Controller('test')
  class SlowController {
    constructor(private readonly prisma: PrismaService) {}

    @Get('slow')
    async slow() {
      entered.open();
      await release.opened;
      return this.prisma.$queryRaw`SELECT 1 AS ok`;
    }
  }
  @Module({ controllers: [SlowController] })
  class SlowModule {}

  it('lets an in-flight request finish before the database is disconnected', async () => {
    const t = await createTestApp({ extraImports: [SlowModule] });
    const agent = new Agent({ keepAlive: true });
    const events: string[] = [];
    const disconnect = t.prisma.$disconnect.bind(t.prisma);
    vi.spyOn(t.prisma, '$disconnect').mockImplementation(() => {
      events.push('disconnect');
      return disconnect();
    });
    await t.app.listen(0, '127.0.0.1');
    const { port } = t.http.address() as AddressInfo;

    const inFlight = keepAliveGet(port, '/test/slow', agent).then((res) => {
      events.push('response');
      return res;
    });
    await entered.opened;
    const started = Date.now();
    const closing = t.app.close();
    // Give the shutdown time to reach the point where it waits for the open request.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(events).toEqual([]);
    release.open();

    expect(await inFlight).toEqual({ status: 200, body: '[{"ok":1}]' });
    await closing;
    expect(events).toEqual(['response', 'disconnect']);
    // The idle keep-alive connection must not hold the exit back (Docker kills after 10 s).
    expect(Date.now() - started).toBeLessThan(4000);
    agent.destroy();
    await t.close();
  });

  it('/readyz turns 503 as soon as the shutdown starts', async () => {
    const reached = gate();
    const proceed = gate();
    // Holds the shutdown open while the server is still listening.
    @Injectable()
    class Blocker implements BeforeApplicationShutdown {
      async beforeApplicationShutdown() {
        reached.open();
        await proceed.opened;
      }
    }
    @Module({ providers: [Blocker] })
    class BlockerModule {}

    const t = await createTestApp({ extraImports: [BlockerModule] });
    await t.app.listen(0, '127.0.0.1');
    expect((await request(t.http).get('/readyz')).status).toBe(200);

    const closing = t.app.close();
    await reached.opened;
    expect((await request(t.http).get('/readyz')).status).toBe(503);
    expect((await request(t.http).get('/healthz')).status).toBe(200);
    proceed.open();
    await closing;
    await t.close();
  });
});
