import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { pricingProvider } from './pricing';

@Module({
  imports: [AuthModule],
  controllers: [CatalogController],
  providers: [CatalogService, pricingProvider],
  // Cart (and later Orders) price lines with the same strategy.
  exports: [pricingProvider],
})
export class CatalogModule {}
