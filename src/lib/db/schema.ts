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

export const rateLimits = pgTable(
  'rate_limits',
  {
    key: text('key').notNull(),
    windowStart: at('window_start').notNull(),
    count: integer('count').notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);
