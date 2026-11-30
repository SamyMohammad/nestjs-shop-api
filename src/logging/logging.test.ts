import { Controller, Get, Logger, Module, Post, Res } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import type { Response } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { captureLogs, type LogLine } from '../../test/log-capture';
import { LOG_DESTINATION } from './logging.module';

@Controller('test')
class LoggingController {
  private readonly logger = new Logger('LoggingController');

  @Get('log')
  log() {
    this.logger.log('hello from the handler');
    return { ok: true };
  }

  @Get('cookie')
  cookie(@Res({ passthrough: true }) res: Response) {
    res.cookie('session', 'set-cookie-secret');
    return { ok: true };
  }

  @Post('boom')
  boom(): never {
    throw new Error('kaboom-unexpected');
  }
}
@Module({ controllers: [LoggingController] })
class LoggingTestModule {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const completion = (line: LogLine) => 'res' in line;
const withMessage = (msg: string) => (line: LogLine) => line.msg === msg;

describe('logging', () => {
  const logs = captureLogs();
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({
      env: { LOG_LEVEL: 'info' },
      extraImports: [LoggingTestModule],
      override: (b) => b.overrideProvider(LOG_DESTINATION).useValue(logs.stream),
    });
  });
  afterAll(() => t.close());
  beforeEach(() => logs.clear());

  describe('request id', () => {
    it('keeps a well-formed incoming x-request-id and echoes it', async () => {
      const res = await request(t.http).get('/test/log').set('x-request-id', 'abc.DEF_1-2');
      expect(res.headers['x-request-id']).toBe('abc.DEF_1-2');
      const [line] = await logs.find(withMessage('hello from the handler'));
      expect(line).toMatchObject({ reqId: 'abc.DEF_1-2', context: 'LoggingController' });
    });

    it.each([
      ['too long', 'a'.repeat(65)],
      ['spaces', 'two words'],
      ['markup', '<script>'],
    ])('replaces a malformed one (%s) with a UUID', async (_name, value) => {
      const res = await request(t.http).get('/test/log').set('x-request-id', value);
      expect(res.headers['x-request-id']).toMatch(UUID);
      const [line] = await logs.find(completion);
      expect(line?.reqId).toBe(res.headers['x-request-id']);
    });

    it('creates one when none is sent', async () => {
      const first = await request(t.http).get('/test/log');
      const second = await request(t.http).get('/test/log');
      expect(first.headers['x-request-id']).toMatch(UUID);
      expect(second.headers['x-request-id']).not.toBe(first.headers['x-request-id']);
    });

    it('also covers requests the body parser rejects', async () => {
      const res = await request(t.http)
        .post('/test/boom')
        .set('content-type', 'application/json')
        .send('{ "password": "raw-body-secret"');
      expect(res.status).toBe(400);
      expect(res.headers['x-request-id']).toMatch(UUID);
      const found = await logs.find(completion);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ reqId: res.headers['x-request-id'] });
      expect(logs.raw()).not.toContain('raw-body-secret');
    });
  });

  describe('secrets', () => {
    it('redacts the credentials Vercel and its CI send', async () => {
      const headers = [
        'x-vercel-protection-bypass',
        'x-vercel-oidc-token',
        'x-vercel-proxy-signature',
        'x-vercel-sc-headers',
      ];
      await request(t.http)
        .get('/test/log')
        .set(Object.fromEntries(headers.map((name) => [name, `${name}-value`])));
      const [line] = await logs.find(completion);
      const { req } = line as { req: { headers: LogLine } };
      for (const name of headers) {
        expect(req.headers[name]).toBe('[Redacted]');
        expect(logs.raw()).not.toContain(`${name}-value`);
      }
    });

    it('redacts credentials from request and response headers', async () => {
      await request(t.http)
        .get('/test/cookie')
        .set('authorization', 'Bearer authorization-secret')
        .set('cookie', 'session=cookie-secret')
        .set('stripe-signature', 't=1,v1=signature-secret')
        .set('idempotency-key', 'idempotency-secret')
        .set('referer', 'http://shop.test/reset?token=referer-secret');
      const [line] = await logs.find(completion);
      const { req, res } = line as { req: { headers: LogLine }; res: { headers: LogLine } };
      for (const name of ['authorization', 'cookie', 'stripe-signature', 'idempotency-key']) {
        expect(req.headers[name]).toBe('[Redacted]');
      }
      expect(res.headers['set-cookie']).toBe('[Redacted]');
      for (const secret of [
        'authorization-secret',
        'cookie-secret',
        'signature-secret',
        'idempotency-secret',
        'referer-secret',
      ]) {
        expect(logs.raw()).not.toContain(secret);
      }
    });

    it('never logs a query string', async () => {
      await request(t.http).get('/test/log?token=query-secret&password=other-secret');
      await request(t.http).get('/nope?token=query-secret');
      const found = await logs.find((l) => completion(l) && (l.req as LogLine).url === '/nope');
      expect(found).toHaveLength(1);
      expect(logs.raw()).not.toContain('query-secret');
      expect(logs.raw()).not.toContain('other-secret');
    });

    it('never logs a request body, not even when the handler fails', async () => {
      await request(t.http).post('/test/boom').send({ password: 'request-body-secret' });
      await logs.find(completion);
      expect(logs.raw()).not.toContain('request-body-secret');
    });
  });

  describe('automatic request logs', () => {
    it('writes one JSON line per request with method, path and status', async () => {
      await request(t.http).get('/test/log');
      const found = await logs.find(completion);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        req: { method: 'GET', url: '/test/log' },
        res: { statusCode: 200 },
      });
    });

    it.each(['/healthz', '/readyz', '/healthz?probe=1'])('skips %s', async (path) => {
      const res = await request(t.http).get(path);
      expect(res.headers['x-request-id']).toMatch(UUID);
      // A later request proves the logger had every chance to write the health one.
      await request(t.http).get('/test/log');
      await logs.find(completion);
      expect(logs.lines().filter(completion)).toHaveLength(1);
    });

    it('logs a 5xx once, with the error and the request id', async () => {
      const res = await request(t.http).post('/test/boom').set('x-request-id', 'boom-1');
      expect(res.status).toBe(500);
      await logs.find(completion);
      const errors = logs.lines().filter((l) => (l.level as number) >= 50);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({
        reqId: 'boom-1',
        err: { message: 'kaboom-unexpected' },
        res: { statusCode: 500 },
      });
      expect((errors[0]?.err as LogLine).stack).toContain('LoggingController');
      expect(logs.raw().match(/kaboom-unexpected\\n/g)).toHaveLength(1);
    });
  });

  describe('trace ids', () => {
    it('adds trace_id and span_id inside an active span, and only there', async () => {
      const span = trace.wrapSpanContext({
        traceId: '0af7651916cd43dd8448eb211c80319c',
        spanId: 'b7ad6b7169203331',
        traceFlags: 1,
      });
      const spy = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span);
      new Logger('Spec').log('inside a span');
      spy.mockRestore();
      new Logger('Spec').log('outside a span');

      const [inside] = await logs.find(withMessage('inside a span'));
      expect(inside).toMatchObject({
        trace_id: '0af7651916cd43dd8448eb211c80319c',
        span_id: 'b7ad6b7169203331',
      });
      const [outside] = await logs.find(withMessage('outside a span'));
      expect(outside).not.toHaveProperty('trace_id');
    });
  });
});
