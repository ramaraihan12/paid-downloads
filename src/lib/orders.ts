import { randomUUID } from 'node:crypto';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { Paper } from './catalog';
import { db } from './db';
import { orders, rateLimits, testpayPayments, webhookEvents } from './db/schema';
import type { Currency } from './money';
import type { PaymentEvent } from './payments/provider';
import { testpay } from './payments/testpay';
import { SESSION_DAYS } from './session';

export type Order = typeof orders.$inferSelect;
export type Outcome = 'applied' | 'ignored' | 'rejected' | 'duplicate';

export class UnknownPaymentError extends Error {}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function createOrder(input: {
  sessionHash: string;
  paper: Paper;
  currency: Currency;
}): Promise<{ checkoutUrl: string }> {
  const { sessionHash, paper, currency } = input;
  await deleteExpired();

  const id = randomUUID();
  const amount = paper.prices[currency];
  const { paymentId, checkoutUrl } = await testpay.createPayment({
    orderId: id,
    amount,
    currency,
    description: paper.name,
  });
  await db.insert(orders).values({
    id,
    sessionHash,
    paperSlug: paper.slug,
    currency,
    amount,
    provider: 'testpay',
    providerPaymentId: paymentId,
    checkoutUrl,
  });
  return { checkoutUrl };
}

/** Undefined for an order that belongs to another session, the same as for one that does not exist. */
export async function getOrder(id: string, sessionHash: string): Promise<Order | undefined> {
  if (!UUID.test(id)) return undefined;
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, id), eq(orders.sessionHash, sessionHash)));
  return order;
}

export function listOrders(sessionHash: string): Promise<Order[]> {
  return db
    .select()
    .from(orders)
    .where(eq(orders.sessionHash, sessionHash))
    .orderBy(desc(orders.createdAt))
    .limit(50);
}

/**
 * Providers deliver events more than once and out of order. Recording the event and moving the
 * order commit together, so a delivery that fails halfway can simply be sent again.
 */
export function applyPaymentEvent(provider: string, event: PaymentEvent): Promise<Outcome> {
  return db.transaction(async (tx) => {
    // The lock makes simultaneous deliveries for one order wait for each other.
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.provider, provider), eq(orders.providerPaymentId, event.paymentId)))
      .for('update');
    if (!order) throw new UnknownPaymentError('no order has this payment');

    const outcome = decide(order, event);
    const recorded = await tx
      .insert(webhookEvents)
      .values({ provider, eventId: event.id, type: event.type, outcome })
      .onConflictDoNothing()
      .returning({ eventId: webhookEvents.eventId });
    if (recorded.length === 0) return 'duplicate';

    if (outcome === 'applied') {
      await tx
        .update(orders)
        .set(
          event.type === 'payment.succeeded'
            ? { status: 'paid', paidAt: sql`now()` }
            : { status: 'failed' },
        )
        .where(eq(orders.id, order.id));
    }
    return outcome;
  });
}

function decide(order: Order, event: PaymentEvent): Exclude<Outcome, 'duplicate'> {
  if (event.amount !== order.amount || event.currency !== order.currency) return 'rejected';
  // Received money outranks a failure, whichever arrives first. Nothing moves an order out of paid.
  if (event.type === 'payment.succeeded') return order.status === 'paid' ? 'ignored' : 'applied';
  return order.status === 'pending' ? 'applied' : 'ignored';
}

/** Runs on every purchase, so nothing has to run on a schedule. */
async function deleteExpired(): Promise<void> {
  const cutoff = new Date(Date.now() - SESSION_DAYS * 24 * 60 * 60 * 1000);
  await Promise.all([
    db.delete(orders).where(lt(orders.createdAt, cutoff)),
    db.delete(testpayPayments).where(lt(testpayPayments.createdAt, cutoff)),
    db.delete(webhookEvents).where(lt(webhookEvents.receivedAt, cutoff)),
    db.delete(rateLimits).where(lt(rateLimits.windowStart, cutoff)),
  ]);
}
