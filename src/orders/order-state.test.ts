import { describe, expect, it } from 'vitest';
import { OrderStatus } from '../generated/prisma/enums';
import { assertTransition, canTransition, IllegalTransitionError } from './order-state';

const LEGAL: [OrderStatus, OrderStatus][] = [
  ['PENDING_PAYMENT', 'PAID'],
  ['PENDING_PAYMENT', 'CANCELLED'],
  ['PENDING_PAYMENT', 'EXPIRED'],
  ['PAID', 'FULFILLED'],
  ['PAID', 'REFUNDED'],
];

describe('order state machine', () => {
  it.each(LEGAL)('allows %s -> %s', (from, to) => {
    expect(() => assertTransition(from, to)).not.toThrow();
  });

  it('rejects every other move with IllegalTransitionError (409)', () => {
    const all = Object.values(OrderStatus);
    const illegal = all.flatMap((from) =>
      all.filter((to) => !LEGAL.some(([f, t]) => f === from && t === to)).map((to) => [from, to]),
    ) as [OrderStatus, OrderStatus][];
    expect(illegal.length).toBe(36 - LEGAL.length);

    for (const [from, to] of illegal) {
      expect(canTransition(from, to)).toBe(false);
      expect(() => assertTransition(from, to)).toThrow(IllegalTransitionError);
    }
    expect(new IllegalTransitionError('PAID', 'CANCELLED').status).toBe(409);
  });

  it('final states have no way out', () => {
    for (const from of ['FULFILLED', 'CANCELLED', 'EXPIRED', 'REFUNDED'] as const) {
      for (const to of Object.values(OrderStatus)) expect(canTransition(from, to)).toBe(false);
    }
  });
});
