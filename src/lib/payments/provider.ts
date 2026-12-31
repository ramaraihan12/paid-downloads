import type { Currency } from '../money';

export type PaymentEvent = {
  id: string;
  type: 'payment.succeeded' | 'payment.failed';
  paymentId: string;
  amount: number;
  currency: Currency;
};

export class InvalidSignatureError extends Error {}

export interface PaymentProvider {
  createPayment(input: {
    orderId: string;
    amount: number;
    currency: Currency;
    description: string;
  }): Promise<{ paymentId: string; checkoutUrl: string }>;
  /** Throws InvalidSignatureError unless the provider signed exactly this body, recently. */
  verifyWebhook(body: string, headers: Headers): Promise<PaymentEvent>;
}
