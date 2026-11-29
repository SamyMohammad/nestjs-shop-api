import { Injectable } from '@nestjs/common';
import type { PaymentGateway, PaymentStatus } from './payment-gateway';

// In-memory adapter with Stripe-like semantics (a PaymentIntent that starts unpaid and later
// becomes succeeded). Used by the tests and for local dev; it never touches the network.
@Injectable()
export class FakeStripeAdapter implements PaymentGateway {
  private readonly payments = new Map<string, { status: PaymentStatus; amount: number }>();
  private failNext = false;

  createPayment(order: { id: string; totalCents: number; currency: string }) {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('payment provider is down'));
    }
    const ref = `pi_${order.id}`;
    this.payments.set(ref, { status: 'requires_payment_method', amount: order.totalCents });
    return Promise.resolve({ ref, clientSecret: `${ref}_secret` });
  }

  getPayment(ref: string) {
    const payment = this.payments.get(ref);
    if (!payment) return Promise.reject(new Error(`no such payment ${ref}`));
    return Promise.resolve({ status: payment.status });
  }

  // Test controls: what the customer (or the provider) does outside our API.
  succeed(ref: string): void {
    this.set(ref, 'succeeded');
  }

  cancel(ref: string): void {
    this.set(ref, 'canceled');
  }

  failNextCreate(): void {
    this.failNext = true;
  }

  private set(ref: string, status: PaymentStatus): void {
    const payment = this.payments.get(ref);
    if (!payment) throw new Error(`no such payment ${ref}`);
    payment.status = status;
  }
}
