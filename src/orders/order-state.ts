import { AppError } from '../common/app-error';
import type { OrderStatus } from '../generated/prisma/enums';

// State machine: the only legal moves. Anything not listed (including every move out of a
// final state) is illegal. Webhooks, cancel and reconciliation all go through assertTransition.
const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ['PAID', 'CANCELLED', 'EXPIRED'],
  PAID: ['FULFILLED', 'REFUNDED'],
  FULFILLED: [],
  CANCELLED: [],
  EXPIRED: [],
  REFUNDED: [],
};

export class IllegalTransitionError extends AppError {
  constructor(
    readonly from: OrderStatus,
    readonly to: OrderStatus,
  ) {
    super(409, `Order cannot go from ${from} to ${to}`);
  }
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}
