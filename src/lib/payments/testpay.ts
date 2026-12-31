import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../db';
import { testpayDeliveries, testpayPayments, testpayRefunds } from '../db/schema';
import { env } from '../env';
import type { Outcome } from '../orders';
import {
  InvalidSignatureError,
  RefundRefusedError,
  type PaymentEvent,
  type PaymentProvider,
} from './provider';

export type TestPayment = typeof testpayPayments.$inferSelect;
export type TestRefund = typeof testpayRefunds.$inferSelect;
export type TestDelivery = typeof testpayDeliveries.$inferSelect;

export const faults = ['again', 'burst', 'contradiction', 'wrong-amount', 'forged'] as const;
export type Fault = (typeof faults)[number];

const TOLERANCE_SECONDS = 300;
const PAYMENT_ID = /^pay_[\w-]{22}$/;
const REFUND_ID = /^ref_[\w-]{22}$/;

const now = () => Math.floor(Date.now() / 1000);

function sign(timestamp: number, body: string, secret = env('TESTPAY_SECRET')): Buffer {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest();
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

  createRefund({ key, paymentId, amount }) {
    return db.transaction(async (tx) => {
      // Refunds of one payment are counted one at a time, so together they cannot exceed it.
      const [payment] = await tx
        .select()
        .from(testpayPayments)
        .where(eq(testpayPayments.id, paymentId))
        .for('update');
      const refunds = await tx
        .select()
        .from(testpayRefunds)
        .where(eq(testpayRefunds.paymentId, paymentId));
      const known = refunds.find((refund) => refund.key === key);
      if (known) return { refundId: known.id };

      const taken = refunds
        .filter(({ status }) => status !== 'failed')
        .reduce((total, refund) => total + refund.amount, 0);
      if (payment?.status !== 'succeeded' || taken + amount > payment.amount) {
        throw new RefundRefusedError('the payment does not have this much left');
      }
      const id = `ref_${randomBytes(16).toString('base64url')}`;
      await tx.insert(testpayRefunds).values({ id, paymentId, key, amount });
      return { refundId: id };
    });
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

export function listTestRefunds(paymentId: string): Promise<TestRefund[]> {
  return db
    .select()
    .from(testpayRefunds)
    .where(eq(testpayRefunds.paymentId, paymentId))
    .orderBy(asc(testpayRefunds.createdAt));
}

export function listTestDeliveries(paymentId: string): Promise<TestDelivery[]> {
  return db
    .select()
    .from(testpayDeliveries)
    .where(eq(testpayDeliveries.paymentId, paymentId))
    .orderBy(desc(testpayDeliveries.id))
    .limit(10);
}

/** What an event is about: a payment, or one refund of it. */
type Subject = { payment: TestPayment; refund?: TestRefund };

async function findSubject(id: string): Promise<Subject | undefined> {
  if (!REFUND_ID.test(id)) {
    const payment = await getTestPayment(id);
    return payment && { payment };
  }
  const [subject] = await db
    .select({ payment: testpayPayments, refund: testpayRefunds })
    .from(testpayRefunds)
    .innerJoin(testpayPayments, eq(testpayPayments.id, testpayRefunds.paymentId))
    .where(eq(testpayRefunds.id, id));
  return subject;
}

/**
 * Answers a payment or a refund. The first outcome sticks, and settling again only sends the same
 * event another time. With `lose` the shop never hears about it.
 */
export async function settleTestSubject(
  id: string,
  outcome: 'succeeded' | 'failed',
  lose = false,
): Promise<{ reference: string; paymentId: string; delivered: boolean } | undefined> {
  if (!PAYMENT_ID.test(id) && !REFUND_ID.test(id)) return undefined;
  const table = REFUND_ID.test(id) ? testpayRefunds : testpayPayments;
  await db
    .update(table)
    .set({ status: outcome })
    .where(and(eq(table.id, id), eq(table.status, 'open')));

  const subject = await findSubject(id);
  if (!subject) return undefined;
  const event = eventAbout(subject);
  if (lose) await record(event);
  return {
    reference: subject.payment.reference,
    paymentId: subject.payment.id,
    delivered: !lose && (await deliver(event)),
  };
}

/** Sends the shop a message it has to cope with. Returns the payment it belongs to. */
export async function sendTestFault(id: string, fault: Fault): Promise<string | undefined> {
  const subject = await findSubject(id);
  if (!subject) return undefined;
  const { status } = subject.refund ?? subject.payment;
  if (status === 'open') return undefined;
  const event = eventAbout(subject);

  if (fault === 'again') await deliver(event);
  if (fault === 'burst') await Promise.all([deliver(event), deliver(event), deliver(event)]);
  if (fault === 'contradiction') {
    // The other way round would be a signed approval of money that never moved.
    if (status !== 'succeeded') return undefined;
    await deliver({ ...eventAbout(subject, 'failed'), id: `${event.id}_late` });
  }
  if (fault === 'wrong-amount') {
    await deliver({ ...event, id: `${event.id}_wrong`, amount: event.amount + 1 });
  }
  if (fault === 'forged') await deliver(event, randomBytes(32).toString('hex'));
  return subject.payment.id;
}

function eventAbout(
  { payment, refund }: Subject,
  outcome = (refund ?? payment).status,
): PaymentEvent {
  if (outcome === 'open') throw new Error('nothing to tell the shop yet');
  const { id, amount } = refund ?? payment;
  const { currency } = payment;
  // The id is derived from the subject, so every delivery of its outcome carries the same one.
  const event = { id: `evt_${id}`, paymentId: payment.id, amount, currency };
  return refund
    ? { ...event, type: `refund.${outcome}`, refundId: refund.id }
    : { ...event, type: `payment.${outcome}` };
}

async function deliver(event: PaymentEvent, secret = env('TESTPAY_SECRET')): Promise<boolean> {
  const body = JSON.stringify(event);
  const timestamp = now();
  let response: Response | undefined;
  let outcome: Outcome | undefined;
  try {
    response = await fetch(`${env('APP_URL')}/api/webhooks/testpay`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'testpay-signature': `t=${timestamp},v1=${sign(timestamp, body, secret).toString('hex')}`,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) ({ outcome } = (await response.json()) as { outcome: Outcome });
  } catch {
    // Recorded below as no answer, or as an answer that could not be read.
  }
  await record(event, response?.status, outcome);
  return response?.ok ?? false;
}

async function record(
  { paymentId, type, amount }: PaymentEvent,
  answer?: number,
  outcome?: Outcome,
) {
  await db.insert(testpayDeliveries).values({ paymentId, type, amount, answer, outcome });
}
