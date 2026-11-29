import { Controller, Inject, Injectable, Module, Post, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test/helpers';
import { FakeClock } from '../test/fake-clock';
import { CLOCK, type Clock } from './common/clock';

// Test-only route that echoes the raw bytes: proves `rawBody: true` reached the test app.
@Controller('test')
class RawEchoController {
  @Post('raw')
  echo(@Req() req: Request & { rawBody?: Buffer }): string {
    return req.rawBody?.toString() ?? 'no raw body';
  }
}
@Module({ controllers: [RawEchoController] })
class RawEchoModule {}

describe('app smoke', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ extraImports: [RawEchoModule] });
  });
  afterAll(() => t.close());

  it('GET /healthz is 200 and the database answers', async () => {
    const res = await request(t.http).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('unknown routes answer problem+json (configureApp installed the filter)', async () => {
    const res = await request(t.http).get('/nope');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ type: 'about:blank', title: 'Not Found', status: 404 });
  });

  it('malformed JSON is a 400 problem, not a 500', async () => {
    const res = await request(t.http)
      .post('/test/raw')
      .set('content-type', 'application/json')
      .send('{ not json');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
  });

  it('keeps the raw request body byte for byte', async () => {
    const body = '{ "a" :   1 }';
    const res = await request(t.http)
      .post('/test/raw')
      .set('content-type', 'application/json')
      .send(body);
    expect(res.text).toBe(body);
  });
});

// The DI container in a few lines: swap a provider with `overrideProvider`.
@Injectable()
class Formatter {
  format(h: number): string {
    return h < 12 ? 'morning' : 'afternoon';
  }
}

@Injectable()
class Greeter {
  // `formatter` has no @Inject(): Nest finds it from the emitted decorator metadata.
  // If SWC did not emit it, this test would fail with "undefined".
  constructor(
    private readonly formatter: Formatter,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  greet(): string {
    return `good ${this.formatter.format(this.clock.now().getUTCHours())}`;
  }
}

describe('DI container with a fake clock', () => {
  it('uses the clock we override', async () => {
    const clock = new FakeClock(new Date('2026-01-01T08:00:00Z'));
    const moduleRef = await Test.createTestingModule({
      providers: [Formatter, Greeter, { provide: CLOCK, useValue: new FakeClock() }],
    })
      .overrideProvider(CLOCK)
      .useValue(clock)
      .compile();
    const greeter = moduleRef.get(Greeter);

    expect(greeter.greet()).toBe('good morning');
    clock.advance(6 * 3_600_000);
    expect(greeter.greet()).toBe('good afternoon');
  });
});
