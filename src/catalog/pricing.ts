import type { Provider } from '@nestjs/common';
import { CONFIG, type Config } from '../config/config';

// Strategy pattern: one question ("what does one unit cost?"), several interchangeable answers.
export interface PricingStrategy {
  unitPriceCents(product: { priceCents: number }): number;
}

export const PRICING = Symbol('PRICING');

export class StandardPricing implements PricingStrategy {
  unitPriceCents(product: { priceCents: number }): number {
    return product.priceCents;
  }
}

export class PercentOffPricing implements PricingStrategy {
  constructor(private readonly percent: number) {}

  unitPriceCents(product: { priceCents: number }): number {
    // Integer maths only: multiply first, add 50 to round half up, then divide. No floats on money.
    return Math.floor((product.priceCents * (100 - this.percent) + 50) / 100);
  }
}

// Factory pattern: config decides which strategy the rest of the app receives under PRICING.
export const pricingProvider: Provider = {
  provide: PRICING,
  inject: [CONFIG],
  useFactory: (config: Config): PricingStrategy =>
    config.pricing.strategy === 'percent-off'
      ? new PercentOffPricing(config.pricing.percentOff)
      : new StandardPricing(),
};
