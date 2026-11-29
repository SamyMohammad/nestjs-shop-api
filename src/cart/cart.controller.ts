import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ZodPipe } from '../common/zod.pipe';
import { CartService } from './cart.service';

const qty = z.number().int().min(1).max(100);
const addSchema = z.object({ productId: z.string().min(1), qty });
const qtySchema = z.object({ qty });

// Every route here is "my cart": the user comes from the token, never from the URL.
@Controller('cart')
@UseGuards(JwtAuthGuard)
export class CartController {
  constructor(private readonly cart: CartService) {}

  @Get()
  view(@CurrentUser() user: AuthUser) {
    return this.cart.view(user.id);
  }

  @Post('items')
  add(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(addSchema)) body: z.infer<typeof addSchema>,
  ) {
    return this.cart.add(user.id, body.productId, body.qty);
  }

  @Patch('items/:productId')
  setQty(
    @CurrentUser() user: AuthUser,
    @Param('productId') productId: string,
    @Body(new ZodPipe(qtySchema)) body: z.infer<typeof qtySchema>,
  ) {
    return this.cart.setQty(user.id, productId, body.qty);
  }

  @Delete('items/:productId')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('productId') productId: string) {
    return this.cart.remove(user.id, productId);
  }
}
