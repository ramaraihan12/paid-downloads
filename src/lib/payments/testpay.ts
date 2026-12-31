import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../db';
import { testpayPayments } from '../db/schema';
import { env } from '../env';
import { InvalidSignatureError, type PaymentEvent, type PaymentProvider } from './provider';

export type TestPayment = typeof testpayPayments.$inferSelect;

const TOLERANCE_SECONDS = 300;
const PAYMENT_ID = /^pay_[\w-]{22}$/;

const now = () => Math.floor(Date.now() / 1000);

function sign(timestamp: number, body: string): Buffer {
  return createHmac('sha256', env('TESTPAY_SECRET')).update(`${timestamp}.${body}`).digest();
}

export const testpay: PaymentProvider = {
  async createPayment({ orderId, amount, currency, description }) {
    // Whoever has the id can settle the payment, so it has to be unguessable.
    const id = `pay_${randomBytes(16).toString('base64url')}`;
    await db
      .insert(testpayPayments)
      .values({ id, reference: orderId, description, currency, amount });
    return { paymentId: id, checkoutUrl: `/testpay/${id}` };
  },

  async verifyWebhook(body, headers) {
    const header = headers.get('testpay-signature') ?? '';
    const [, t, v1] = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header) ?? [];
    if (!t || !v1) throw new InvalidSignatureError('missing or malformed signature');
    if (!timingSafeEqual(Buffer.from(v1, 'hex'), sign(Number(t), body))) {
      throw new InvalidSignatureError('signature does not match');
    }
    if (Math.abs(now() - Number(t)) > TOLERANCE_SECONDS) {
      throw new InvalidSignatureError('signature is not recent');
    }
    return JSON.parse(body) as PaymentEvent;
  },
};

export async function getTestPayment(id: string): Promise<TestPayment | undefined> {
  if (!PAYMENT_ID.test(id)) return undefined;
  const [payment] = await db.select().from(testpayPayments).where(eq(testpayPayments.id, id));
  return payment;
}

/** The first outcome sticks. Settling again only sends the same event another time. */
export async function settleTestPayment(
  id: string,
  outcome: 'succeeded' | 'failed',
): Promise<{ reference: string; delivered: boolean } | undefined> {
  if (!PAYMENT_ID.test(id)) return undefined;
  const [settled] = await db
    .update(testpayPayments)
    .set({ status: outcome })
    .where(and(eq(testpayPayments.id, id), eq(testpayPayments.status, 'open')))
    .returning();
  const payment = settled ?? (await getTestPayment(id));
  return payment && { reference: payment.reference, delivered: await deliver(payment) };
}

async function deliver(payment: TestPayment): Promise<boolean> {
  const event: PaymentEvent = {
    // Derived from the payment, so every delivery carries the same event id.
    id: `evt_${payment.id}`,
    type: payment.status === 'succeeded' ? 'payment.succeeded' : 'payment.failed',
    paymentId: payment.id,
    amount: payment.amount,
    currency: payment.currency,
  };
  const body = JSON.stringify(event);
  const timestamp = now();
  try {
    const response = await fetch(`${env('APP_URL')}/api/webhooks/testpay`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'testpay-signature': `t=${timestamp},v1=${sign(timestamp, body).toString('hex')}`,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
