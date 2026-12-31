import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Currency } from '../money';
import type { Outcome } from '../orders';
import type { PaymentEvent } from '../payments/provider';

const at = (name: string) => timestamp(name, { withTimezone: true });

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // SHA-256 of the visitor's session cookie. The cookie itself is never stored.
    sessionHash: text('session_hash').notNull(),
    paperSlug: text('paper_slug').notNull(),
    currency: text('currency').$type<Currency>().notNull(),
    // Smallest unit of the currency, copied from the catalogue when the order is made.
    amount: integer('amount').notNull(),
    // Money on its way back, and money that is back. A failed refund leaves both.
    refundPendingAmount: integer('refund_pending_amount').notNull().default(0),
    refundedAmount: integer('refunded_amount').notNull().default(0),
    status: text('status', { enum: ['pending', 'paid', 'failed'] })
      .notNull()
      .default('pending'),
    provider: text('provider').notNull(),
    providerPaymentId: text('provider_payment_id'),
    checkoutUrl: text('checkout_url'),
    createdAt: at('created_at').notNull().defaultNow(),
    paidAt: at('paid_at'),
  },
  (t) => [
    unique('orders_provider_payment').on(t.provider, t.providerPaymentId),
    index('orders_session').on(t.sessionHash, t.createdAt),
    index('orders_created').on(t.createdAt),
    check('orders_amount_positive', sql`${t.amount} > 0`),
    check('orders_status_known', sql`${t.status} in ('pending', 'paid', 'failed')`),
    check('orders_paid_has_time', sql`(${t.status} = 'paid') = (${t.paidAt} is not null)`),
    // The last line of defence: whatever the code does, an order never gives back more than it took.
    check(
      'orders_refunds_fit',
      sql`${t.refundPendingAmount} >= 0 and ${t.refundedAmount} >= 0 and ${t.refundPendingAmount} + ${t.refundedAmount} <= ${t.amount}`,
    ),
  ],
);

export const refunds = pgTable(
  'refunds',
  {
    // Made with the form, so sending the form twice asks for one refund.
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    amount: integer('amount').notNull(),
    status: text('status', { enum: ['pending', 'succeeded', 'failed'] })
      .notNull()
      .default('pending'),
    // Empty until the provider has accepted the request.
    providerRefundId: text('provider_refund_id').unique(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('refunds_order').on(t.orderId, t.createdAt),
    check('refunds_amount_positive', sql`${t.amount} > 0`),
    check('refunds_status_known', sql`${t.status} in ('pending', 'succeeded', 'failed')`),
  ],
);

export const webhookEvents = pgTable(
  'webhook_events',
  {
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    type: text('type').notNull(),
    outcome: text('outcome', { enum: ['applied', 'ignored', 'rejected'] }).notNull(),
    receivedAt: at('received_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.eventId] })],
);

// The built-in test provider's own records. The shop only ever reads them through webhooks.
export const testpayPayments = pgTable(
  'testpay_payments',
  {
    id: text('id').primaryKey(),
    reference: text('reference').notNull(),
    description: text('description').notNull(),
    currency: text('currency').$type<Currency>().notNull(),
    amount: integer('amount').notNull(),
    status: text('status', { enum: ['open', 'succeeded', 'failed'] })
      .notNull()
      .default('open'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('testpay_payments_created').on(t.createdAt)],
);

export const testpayRefunds = pgTable(
  'testpay_refunds',
  {
    id: text('id').primaryKey(),
    paymentId: text('payment_id')
      .notNull()
      .references(() => testpayPayments.id, { onDelete: 'cascade' }),
    // The shop's own id for the refund. Asking again with the same key returns the same refund.
    key: text('key').notNull().unique(),
    amount: integer('amount').notNull(),
    status: text('status', { enum: ['open', 'succeeded', 'failed'] })
      .notNull()
      .default('open'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('testpay_refunds_payment').on(t.paymentId, t.createdAt),
    check('testpay_refunds_amount_positive', sql`${t.amount} > 0`),
  ],
);

// Every webhook the test provider sent or lost, and what the shop answered.
export const testpayDeliveries = pgTable(
  'testpay_deliveries',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    paymentId: text('payment_id')
      .notNull()
      .references(() => testpayPayments.id, { onDelete: 'cascade' }),
    type: text('type').$type<PaymentEvent['type']>().notNull(),
    amount: integer('amount').notNull(),
    // The HTTP status. Empty when no answer came back.
    answer: integer('answer'),
    outcome: text('outcome').$type<Outcome>(),
    sentAt: at('sent_at').notNull().defaultNow(),
  },
  (t) => [index('testpay_deliveries_payment').on(t.paymentId, t.id)],
);

export const rateLimits = pgTable(
  'rate_limits',
  {
    key: text('key').notNull(),
    windowStart: at('window_start').notNull(),
    count: integer('count').notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);
