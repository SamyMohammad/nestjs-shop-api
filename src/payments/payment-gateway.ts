// The port: what the shop needs from a payment provider, in our words. Adapters translate to a
// real provider (Stripe-like) or to a fake. Nothing else in the app imports a provider SDK.
export type PaymentStatus = 'requires_payment_method' | 'succeeded' | 'canceled';

export interface PaymentGateway {
  createPayment(order: {
    id: string;
    totalCents: number;
    currency: string;
  }): Promise<{ ref: string; clientSecret: string }>;
  getPayment(ref: string): Promise<{ status: PaymentStatus }>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
