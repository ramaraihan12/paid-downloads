import type { Currency } from '../money';

export type PaymentEvent = {
  id: string;
  paymentId: string;
  /** Of the payment, or of the refund when the event is about one. */
  amount: number;
  currency: Currency;
} & (
  | { type: 'payment.succeeded' | 'payment.failed' }
  | { type: 'refund.succeeded' | 'refund.failed'; refundId: string }
);

export class InvalidSignatureError extends Error {}
export class RefundRefusedError extends Error {}

export interface PaymentProvider {
  createPayment(input: {
    orderId: string;
    amount: number;
    currency: Currency;
    description: string;
  }): Promise<{ paymentId: string; checkoutUrl: string }>;
  /**
   * Only asks. A webhook brings the answer. The same key returns the same refund, so a request that
   * got lost can be repeated. Throws RefundRefusedError when the payment does not have the money.
   */
  createRefund(input: {
    key: string;
    paymentId: string;
    amount: number;
  }): Promise<{ refundId: string }>;
  /** Throws InvalidSignatureError unless the provider signed exactly this body, recently. */
  verifyWebhook(body: string, headers: Headers): Promise<PaymentEvent>;
}
