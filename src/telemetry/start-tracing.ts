import type { Span } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { PrismaInstrumentation } from '@prisma/instrumentation';
import { isHealthPath } from './health-paths';
import { registerTracingShutdown } from './tracing-handle';

// Health probes and Prometheus scrapes arrive every few seconds and say nothing about users.
export function isUntraced(url: string | undefined): boolean {
  return isHealthPath(url) || /^\/metrics(\?|$)/.test(url ?? '');
}

// The HTTP instrumentation records the query string, and a query string can carry a token.
// Only incoming requests have `url`.
export function hideQuery(span: Pick<Span, 'setAttribute'>, request: object): void {
  if ('url' in request && typeof request.url === 'string' && request.url.includes('?')) {
    span.setAttribute('url.query', 'REDACTED');
  }
}

// Starts OpenTelemetry tracing if a collector is configured; otherwise does nothing at all.
// The exporter, the sampler and the batching read the standard OTEL_* variables themselves.
//
// No @opentelemetry/instrumentation-nestjs-core: version 0.72.1 supports @nestjs/core <12 only.
export function startTracing(env: Record<string, string | undefined>): boolean {
  if (!env.OTEL_EXPORTER_OTLP_ENDPOINT) return false;

  const sdk = new NodeSDK({
    serviceName: env.OTEL_SERVICE_NAME || 'nestjs-shop-api',
    traceExporter: new OTLPTraceExporter(),
    // Traces only: Prometheus scrapes the metrics and the logs go to stdout. Left to its
    // defaults the SDK would push both over OTLP as well.
    metricReaders: [],
    logRecordProcessors: [],
    instrumentations: [
      new HttpInstrumentation({
        // An ignored request also suppresses the spans below it (the readiness database ping).
        ignoreIncomingRequestHook: (req) => isUntraced(req.url),
        requestHook: hideQuery,
      }),
      new ExpressInstrumentation(),
      new PgInstrumentation(),
      new PrismaInstrumentation(),
    ],
  });
  sdk.start();
  registerTracingShutdown(() => sdk.shutdown());
  return true;
}
