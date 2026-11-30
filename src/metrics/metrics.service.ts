import { Injectable } from '@nestjs/common';
import { collectDefaultMetrics, Counter, Histogram, Registry } from '@prometheus-io/client';
import type { NextFunction, Request, Response } from 'express';

export const CHECKOUT_OUTCOMES = [
  'success',
  'replayed',
  'out_of_stock',
  'rejected',
  'payment_unavailable',
  'error',
] as const;
export type CheckoutOutcome = (typeof CHECKOUT_OUTCOMES)[number];

// The route template (`/orders/:id`), never the URL: every distinct label value is a new time
// series. Wildcard routes are middleware mounts, not endpoints.
function routeOf(req: Request): string {
  const path: unknown = req.route?.path;
  return typeof path === 'string' && !path.includes('*') ? path : 'unmatched';
}

// A registry per app instance, not the library's global one: tests build many apps.
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  private readonly httpDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duration of HTTP requests in seconds.',
    labelNames: ['method', 'route', 'status_code'],
    registers: [this.registry],
  });

  private readonly checkouts = new Counter({
    name: 'checkout_total',
    help: 'Checkout requests by outcome.',
    labelNames: ['outcome'],
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
    // Every series exists from the start, so the first event already shows up in a rate.
    for (const outcome of CHECKOUT_OUTCOMES) this.checkouts.inc({ outcome }, 0);
  }

  countCheckout(outcome: CheckoutOutcome): void {
    this.checkouts.inc({ outcome });
  }

  // A middleware, not an interceptor: guards, the body parser and the 404 handler answer requests
  // that no interceptor ever sees. `req.route` is read at the end, after routing has happened.
  httpMiddleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      const stop = this.httpDuration.startTimer();
      res.once('finish', () => {
        stop({ method: req.method, route: routeOf(req), status_code: res.statusCode });
      });
      next();
    };
  }
}
