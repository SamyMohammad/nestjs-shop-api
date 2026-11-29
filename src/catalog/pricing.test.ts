import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { CONFIG, loadConfig } from '../config/config';
import { PercentOffPricing, PRICING, pricingProvider, StandardPricing } from './pricing';
import type { PricingStrategy } from './pricing';

const env = {
  DATABASE_URL: 'postgres://unused',
  JWT_SECRET: 'x'.repeat(32),
  WEBHOOK_SECRET: 'w'.repeat(16),
};

async function pricingFor(extra: Record<string, string>): Promise<PricingStrategy> {
  const moduleRef = await Test.createTestingModule({
    providers: [pricingProvider, { provide: CONFIG, useValue: loadConfig({ ...env, ...extra }) }],
  }).compile();
  return moduleRef.get<PricingStrategy>(PRICING);
}

describe('pricing strategies', () => {
  it('standard charges the list price', () => {
    expect(new StandardPricing().unitPriceCents({ priceCents: 1999 })).toBe(1999);
  });

  it('percent-off takes the percentage off, in whole cents, rounding half up', () => {
    const tenOff = new PercentOffPricing(10);
    expect(tenOff.unitPriceCents({ priceCents: 1000 })).toBe(900);
    expect(tenOff.unitPriceCents({ priceCents: 999 })).toBe(899); // 899.1
    expect(tenOff.unitPriceCents({ priceCents: 995 })).toBe(896); // 895.5 -> 896
    expect(new PercentOffPricing(100).unitPriceCents({ priceCents: 500 })).toBe(0);
    expect(new PercentOffPricing(0).unitPriceCents({ priceCents: 500 })).toBe(500);
  });

  it('the factory provider picks the strategy from config', async () => {
    expect(await pricingFor({})).toBeInstanceOf(StandardPricing);
    expect(await pricingFor({ PRICING: 'standard' })).toBeInstanceOf(StandardPricing);

    const discounted = await pricingFor({ PRICING: 'percent-off', PERCENT_OFF: '25' });
    expect(discounted).toBeInstanceOf(PercentOffPricing);
    expect(discounted.unitPriceCents({ priceCents: 1000 })).toBe(750);
  });
});
