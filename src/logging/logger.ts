import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isSpanContextValid, trace } from '@opentelemetry/api';
import { pino, type DestinationStream, type Logger } from 'pino';
import { pinoHttp, type HttpLogger } from 'pino-http';
import { isHealthPath } from '../telemetry/health-paths';

// Credentials, and `referer` because a URL can carry a token in its query string.
const REDACTED_HEADERS = [
  'req.headers.authorization',
  'req.headers["proxy-authorization"]',
  'req.headers.cookie',
  'req.headers.referer',
  'req.headers["stripe-signature"]',
  'req.headers["idempotency-key"]',
  // Added by Vercel, or sent through it by the deploy job's smoke test.
  'req.headers["x-vercel-protection-bypass"]',
  'req.headers["x-vercel-oidc-token"]',
  'req.headers["x-vercel-proxy-signature"]',
  'req.headers["x-vercel-sc-headers"]',
  'res.headers["set-cookie"]',
];

// The one pino instance of an app: Nest's `Logger` calls and the request logs both go through it.
export function createLogger(level: string, destination: DestinationStream): Logger {
  return pino(
    {
      level,
      redact: REDACTED_HEADERS,
      // Links a log line to its trace. Empty when tracing is off or there is no active span.
      mixin() {
        const span = trace.getActiveSpan()?.spanContext();
        return span && isSpanContextValid(span)
          ? { trace_id: span.traceId, span_id: span.spanId }
          : {};
      },
    },
    destination,
  );
}

const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

// The caller's x-request-id is kept only if it is short and plain; it ends up in every log line.
function requestId(req: IncomingMessage, res: ServerResponse): string {
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
  res.setHeader('x-request-id', id);
  return id;
}

type SerializedRequest = {
  id: unknown;
  method: string;
  url: string;
  headers: Record<string, unknown>;
  remoteAddress?: string;
};

// An allow list: the query string (and the parsed `query` and `params`) can carry secrets.
function serializeRequest({ id, method, url, headers, remoteAddress }: SerializedRequest) {
  return { id, method, url: url.split('?')[0], headers, remoteAddress };
}

// One line per finished request. Request bodies are never logged.
export function createHttpLogger(logger: Logger): HttpLogger {
  return pinoHttp({
    logger,
    genReqId: requestId,
    // `reqId` on every line of a request; the request itself only on the completion line.
    quietReqLogger: true,
    autoLogging: { ignore: (req) => isHealthPath(req.url) },
    customLogLevel: (_req, res, error) => (error || res.statusCode >= 500 ? 'error' : 'info'),
    serializers: { req: serializeRequest },
  });
}
