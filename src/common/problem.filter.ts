import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Prisma } from '../generated/prisma/client';
import { AppError } from './app-error';

// RFC 9457: for type "about:blank" the title is the standard status text.
const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

type Described = { status: number; detail?: string; members?: Record<string, unknown> };

function describe(e: unknown): Described {
  if (e instanceof AppError) return { status: e.status, detail: e.message, members: e.members };
  if (e instanceof HttpException) return { status: e.getStatus(), detail: e.message };
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    // A unique index is the only race-free way to say "already exists", so we map it here once.
    if (e.code === 'P2002') return { status: 409, detail: 'Resource already exists' };
    if (e.code === 'P2025') return { status: 404, detail: 'Resource not found' };
  }
  // Body parser errors (bad JSON, too large) carry their own 4xx status.
  if (e instanceof Error && 'status' in e && typeof e.status === 'number') {
    if (e.status >= 400 && e.status < 500) return { status: e.status, detail: e.message };
  }
  // Never leak internals to the client.
  return { status: 500 };
}

// Error -> RFC 9457 body. Exported because the idempotency layer stores a 4xx result and has to
// replay exactly what the filter would have sent.
export function toProblem(e: unknown, instance: string): { status: number; body: object } {
  const { status, detail, members } = describe(e);
  const body = {
    type: 'about:blank',
    title: TITLES[status] ?? 'Error',
    status,
    ...(detail ? { detail } : {}),
    instance,
    ...members,
  };
  return { status, body };
}

// Every error response goes through here, so every error has the same shape.
@Catch()
export class ProblemFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const { status, body } = toProblem(exception, req.originalUrl);
    // Not logged here: the request logger writes one line when the response is done, and takes
    // the error from `res.err`, so a 5xx is logged once, together with its request id.
    if (status >= 500) {
      res.err = exception instanceof Error ? exception : new Error(String(exception));
    }

    res
      .status(status)
      .set({
        'Content-Type': 'application/problem+json; charset=utf-8',
        // An error must never be reused from a cache for a later request.
        'Cache-Control': 'no-store',
      })
      .send(JSON.stringify(body));
  }
}
