import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export type NewProduct = {
  sku: string;
  name: string;
  priceCents: number;
  currency: string;
  stock: number;
};
export type ProductChanges = Partial<Pick<NewProduct, 'name' | 'priceCents' | 'stock'>> & {
  active?: boolean;
};

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.product.findMany({ where: { active: true }, orderBy: { sku: 'asc' } });
  }

  async get(id: string) {
    const product = await this.prisma.product.findUnique({ where: { id } });
    // An inactive product is hidden, not deleted: old orders still point at it.
    if (!product || !product.active) throw new NotFoundException('Product not found');
    return product;
  }

  // A duplicate sku is a P2002 from the unique index; the problem filter turns it into 409.
  create(data: NewProduct) {
    return this.prisma.product.create({ data });
  }

  // An unknown id is a P2025 from Prisma; the problem filter turns it into 404.
  update(id: string, data: ProductChanges) {
    return this.prisma.product.update({ where: { id }, data });
  }
}
