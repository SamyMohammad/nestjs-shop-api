import { Controller, Headers, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../common/app-error';
import { CLOCK, type Clock } from '../common/clock';
import { CONFIG, type Config } from '../config/config';
import { verifySignature } from './webhook-signature';
import { WebhookService } from './webhook.service';

const eventSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['payment.succeeded', 'payment.failed']),
  data: z.object({ paymentRef: z.string().min(1) }),
});

// No JwtAuthGuard: the caller is the payment provider, and the signature is its credential.
@Controller('webhooks')
export class WebhookController {
  constructor(
    private readonly webhooks: WebhookService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Post('payments')
  @HttpCode(200)
  async receive(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('stripe-signature') signature: string | undefined,
  ) {
    // The signature covers the exact bytes. Re-serialising the parsed JSON would change
    // whitespace and key order, so we verify the raw body (rawBody: true in main.ts and tests).
    if (!req.rawBody) throw new AppError(400, 'Missing request body');
    const check = verifySignature(
      req.rawBody,
      signature,
      this.config.webhook.secret,
      Math.floor(this.clock.now().getTime() / 1000),
      this.config.webhook.toleranceSeconds,
    );
    if (check !== 'ok') throw new AppError(400, `Invalid webhook signature (${check})`);

    let json: unknown;
    try {
      json = JSON.parse(req.rawBody.toString('utf8'));
    } catch {
      throw new AppError(400, 'Webhook body is not JSON');
    }
    const parsed = eventSchema.safeParse(json);
    // A signed event we don't handle (another type) is acknowledged and dropped, not retried.
    if (!parsed.success) return { received: true, result: 'ignored' };

    return { received: true, result: await this.webhooks.handle(parsed.data) };
  }
}
