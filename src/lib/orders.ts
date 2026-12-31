import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, isNull, lt, sql } from 'drizzle-orm';
import type { Paper } from './catalog';
import { db } from './db';
import { orders, rateLimits, refunds, testpayPayments, webhookEvents } from './db/schema';
import type { Currency } from './money';
import { RefundRefusedError, type PaymentEvent } from './payments/provider';
import { testpay } from './payments/testpay';
import { SESSION_DAYS } from './session';

export type Order = typeof orders.$inferSelect;
export type Refund = typeof refunds.$inferSelect;
export type OrderState =
  'pending' | 'failed' | 'paid' | 'partly-refunded' | 'refunding' | 'refunded';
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

/** Does not check whose order it is, so call it only for a verified event. */
export async function findOrderByPayment(
  provider: string,
  paymentId: string,
): Promise<Order | undefined> {
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.provider, provider), eq(orders.providerPaymentId, paymentId)));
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

export function orderState(order: Order): OrderState {
  const { status, amount, refundedAmount, refundPendingAmount } = order;
  if (status !== 'paid') return status;
  if (refundedAmount === amount) return 'refunded';
  if (refundedAmount + refundPendingAmount === amount) return 'refunding';
  return refundedAmount > 0 ? 'partly-refunded' : 'paid';
}

export function canDownload(order: Order): boolean {
  return ['paid', 'partly-refunded'].includes(orderState(order));
}

export function refundable(order: Order): number {
  if (order.status !== 'paid') return 0;
  return order.amount - order.refundedAmount - order.refundPendingAmount;
}

/** Does not check whose order it is, so call it only with an order from getOrder. */
export function listRefunds(orderId: string): Promise<Refund[]> {
  return db
    .select()
    .from(refunds)
    .where(eq(refunds.orderId, orderId))
    .orderBy(asc(refunds.createdAt));
}

/**
 * Sets the money aside before asking the provider, so requests at the same time cannot promise it
 * twice. If the answer gets lost in between, the same key picks the refund up where it stopped.
 */
export async function requestRefund(input: {
  orderId: string;
  sessionHash: string;
  key: string;
  amount: number;
}): Promise<'requested' | 'refused' | 'invalid' | 'stale' | undefined> {
  const { orderId, sessionHash, key, amount } = input;
  if (!UUID.test(orderId) || !UUID.test(key)) return undefined;

  const reserved = await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.sessionHash, sessionHash)))
      .for('update');
    if (!order) return undefined;

    const [known] = await tx.select().from(refunds).where(eq(refunds.id, key));
    if (known) {
      const same = known.orderId === order.id && known.amount === amount;
      return same ? { order, refund: known } : 'stale';
    }
    if (amount < 1 || amount > refundable(order)) return 'invalid';

    // The lock covers one order. Another order can still take the same key first.
    const [refund] = await tx
      .insert(refunds)
      .values({ id: key, orderId: order.id, amount })
      .onConflictDoNothing()
      .returning();
    if (!refund) return 'stale';
    await tx
      .update(orders)
      .set({ refundPendingAmount: order.refundPendingAmount + amount })
      .where(eq(orders.id, order.id));
    return { order, refund };
  });
  if (reserved === undefined || typeof reserved === 'string') return reserved;

  const { order, refund } = reserved;
  if (refund.providerRefundId) return 'requested';
  // Its money is no longer set aside, so the provider must not get a second chance to accept it.
  if (refund.status === 'failed') return 'refused';
  try {
    const { refundId } = await testpay.createRefund({
      key: refund.id,
      paymentId: order.providerPaymentId!,
      amount,
    });
    await db.update(refunds).set({ providerRefundId: refundId }).where(eq(refunds.id, refund.id));
    return 'requested';
  } catch (error) {
    if (!(error instanceof RefundRefusedError)) throw error;
    await release(refund);
    return 'refused';
  }
}

async function release(refund: Refund): Promise<void> {
  await db.transaction(async (tx) => {
    // Only the request that closes the refund gives the money back to the order.
    const closed = await tx
      .update(refunds)
      .set({ status: 'failed' })
      .where(
        and(
          eq(refunds.id, refund.id),
          eq(refunds.status, 'pending'),
          isNull(refunds.providerRefundId),
        ),
      )
      .returning({ id: refunds.id });
    if (closed.length === 0) return;
    await tx
      .update(orders)
      .set({ refundPendingAmount: sql`${orders.refundPendingAmount} - ${refund.amount}` })
      .where(eq(orders.id, refund.orderId));
  });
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

    let refund: Refund | undefined;
    if (event.type === 'refund.succeeded' || event.type === 'refund.failed') {
      [refund] = await tx
        .select()
        .from(refunds)
        .where(and(eq(refunds.orderId, order.id), eq(refunds.providerRefundId, event.refundId)));
      if (!refund) throw new UnknownPaymentError('this order has no such refund');
    }

    const outcome = decide(order, refund, event);
    const recorded = await tx
      .insert(webhookEvents)
      .values({ provider, eventId: event.id, type: event.type, outcome })
      .onConflictDoNothing()
      .returning({ eventId: webhookEvents.eventId });
    if (recorded.length === 0) return 'duplicate';

    if (outcome !== 'applied') return outcome;
    const succeeded = event.type.endsWith('.succeeded');
    if (refund) {
      await tx
        .update(refunds)
        .set({ status: succeeded ? 'succeeded' : 'failed' })
        .where(eq(refunds.id, refund.id));
      // A refund that failed before has already given back what was set aside for it.
      const setAside = refund.status === 'pending' ? refund.amount : 0;
      await tx
        .update(orders)
        .set({
          refundPendingAmount: order.refundPendingAmount - setAside,
          refundedAmount: order.refundedAmount + (succeeded ? refund.amount : 0),
        })
        .where(eq(orders.id, order.id));
    } else {
      await tx
        .update(orders)
        .set(succeeded ? { status: 'paid', paidAt: sql`now()` } : { status: 'failed' })
        .where(eq(orders.id, order.id));
    }
    return outcome;
  });
}

function decide(
  order: Order,
  refund: Refund | undefined,
  event: PaymentEvent,
): Exclude<Outcome, 'duplicate'> {
  const { amount, status } = refund ?? order;
  if (event.amount !== amount || event.currency !== order.currency) return 'rejected';
  // Money that moved outranks a failure, whichever arrives first. Nothing undoes a success.
  if (event.type.endsWith('.failed')) return status === 'pending' ? 'applied' : 'ignored';
  return status === 'paid' || status === 'succeeded' ? 'ignored' : 'applied';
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
