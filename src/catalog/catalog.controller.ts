import { Body, Controller, Get, Param, Patch, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../auth/roles';
import { ZodPipe } from '../common/zod.pipe';
import { CatalogService } from './catalog.service';

const cents = z.number().int().min(0);
const createSchema = z.object({
  sku: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  priceCents: cents,
  currency: z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code, for example USD'),
  stock: cents.default(0),
});
// `.strict()`: sku and currency are not editable, so sending them is an error, not silently ignored.
const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    priceCents: cents,
    stock: cents,
    active: z.boolean(),
  })
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Send at least one field');

@Controller('products')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  list() {
    return this.catalog.list();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.catalog.get(id);
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  async create(
    @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const product = await this.catalog.create(body);
    res.location(`/products/${product.id}`);
    return product;
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(updateSchema)) body: z.infer<typeof updateSchema>,
  ) {
    return this.catalog.update(id, body);
  }
}
