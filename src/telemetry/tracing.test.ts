import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { trace } from '@opentelemetry/api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isHealthPath } from './health-paths';
import { hideQuery, isUntraced, startTracing } from './start-tracing';
import { registerTracingShutdown, shutdownTracing } from './tracing-handle';

describe('health paths (not traced, not access-logged)', () => {
  it.each(['/healthz', '/readyz', '/healthz?x=1', '/readyz/', '/HEALTHZ'])('matches %s', (path) => {
    expect(isHealthPath(path)).toBe(true);
  });

  it.each([undefined, '/', '/health', '/healthz2', '/products?next=/healthz'])(
    'does not match %s',
    (path) => {
      expect(isHealthPath(path)).toBe(false);
    },
  );
});

describe('what goes into spans', () => {
  it.each(['/healthz', '/readyz?x=1', '/metrics', '/metrics?x=1'])('does not trace %s', (url) => {
    expect(isUntraced(url)).toBe(true);
  });

  it.each(['/products', '/metrics-report', '/orders?from=/metrics'])('traces %s', (url) => {
    expect(isUntraced(url)).toBe(false);
  });

  it('hides the query string of an incoming request, which can carry a token', () => {
    const setAttribute = vi.fn();
    hideQuery({ setAttribute }, { url: '/reset?token=secret' });
    expect(setAttribute).toHaveBeenCalledWith('url.query', 'REDACTED');
  });

  it('adds nothing when there is no query string, or for an outgoing request', () => {
    const setAttribute = vi.fn();
    hideQuery({ setAttribute }, { url: '/products' });
    hideQuery({ setAttribute }, {});
    expect(setAttribute).not.toHaveBeenCalled();
  });
});

// tracing.ts requires express so that it gets patched. A second installed copy would silently end
// the Express spans.
it('has one express: the copy the preload patches is the one Nest imports', () => {
  const from = (file: string) => createRequire(join(process.cwd(), file)).resolve('express');
  expect(from('node_modules/@nestjs/platform-express/package.json')).toBe(from('package.json'));
});

describe('tracing', () => {
  afterEach(async () => {
    await shutdownTracing(1000);
    vi.unstubAllEnvs();
    trace.disable();
  });

  it.each([{}, { OTEL_EXPORTER_OTLP_ENDPOINT: '' }])(
    'does nothing without an OTLP endpoint (%o)',
    (env) => {
      expect(startTracing(env)).toBe(false);
      expect(trace.getTracer('spec').startSpan('x').isRecording()).toBe(false);
    },
  );

  it('exports traces, and only traces, to the collector when it shuts down', async () => {
    const paths: string[] = [];
    const collector = createServer((req, res) => {
      paths.push(req.url ?? '');
      req.resume().on('end', () => res.end());
    });
    await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve));
    const { port } = collector.address() as AddressInfo;
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:${port}`);

    try {
      expect(startTracing(process.env)).toBe(true);
      trace.getTracer('spec').startSpan('flushed-on-shutdown').end();
      await shutdownTracing(5000);
      expect(paths).toEqual(['/v1/traces']);
    } finally {
      collector.close();
    }
  });

  it('gives up after the timeout when the flush hangs', async () => {
    registerTracingShutdown(() => new Promise<void>(() => {}));
    const started = Date.now();
    await shutdownTracing(100);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('does not let a failing flush break the shutdown', async () => {
    registerTracingShutdown(() => Promise.reject(new Error('collector unreachable')));
    await expect(shutdownTracing(1000)).resolves.toBeUndefined();
  });

  it('flushes once', async () => {
    const flush = vi.fn(() => Promise.resolve());
    registerTracingShutdown(flush);
    await shutdownTracing(1000);
    await shutdownTracing(1000);
    expect(flush).toHaveBeenCalledTimes(1);
  });
});
