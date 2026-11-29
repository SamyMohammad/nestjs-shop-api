import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AppError } from '../common/app-error';
import { ZodPipe } from '../common/zod.pipe';
import { CheckoutFacade } from './checkout.facade';
import { OrdersService } from './orders.service';

// The checkout has no required input (the cart is the input). `note` exists so a request has a
// payload to fingerprint: the same key with a different note is a different request.
const checkoutSchema = z.object({ note: z.string().max(200).optional() });

@Controller('orders')
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(
    private readonly checkoutFacade: CheckoutFacade,
    private readonly orders: OrdersService,
  ) {}

  @Post('checkout')
  async checkout(
    @CurrentUser() user: AuthUser,
    @Headers('idempotency-key') key: string | undefined,
    @Body(new ZodPipe(checkoutSchema)) body: z.infer<typeof checkoutSchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!key || key.length > 255) {
      throw new AppError(400, 'Send an Idempotency-Key header (1 to 255 characters)');
    }
    const result = await this.checkoutFacade.checkout(user, key, body);

    res.status(result.status);
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    if (result.status >= 400) {
      // A stored error is replayed with the same media type the filter would have used.
      res.setHeader('Content-Type', 'application/problem+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
    } else {
      res.location(`/orders/${(result.body as { id: string }).id}`);
    }
    return result.body;
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.orders.list(user.id);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.orders.get(user, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.orders.cancel(user, id);
  }
}
