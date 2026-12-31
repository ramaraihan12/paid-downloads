import type { Metadata } from 'next';
import Link from 'next/link';
import { Money, Time } from '@/components/local';
import { Mat } from '@/components/mat';
import styles from '@/components/orders.module.css';
import sheet from '@/components/sheet.module.css';
import { findPaper } from '@/lib/catalog';
import { listOrders, orderState } from '@/lib/orders';
import { readSession } from '@/lib/session';

export const metadata: Metadata = { title: 'Your orders', robots: { index: false } };

const statuses = {
  pending: 'Not paid yet',
  failed: 'Declined',
  paid: 'Paid',
  'partly-refunded': 'Partly refunded',
  refunding: 'Refund pending',
  refunded: 'Refunded',
};

export default async function Orders() {
  const session = await readSession();
  const orders = session ? await listOrders(session) : [];

  return (
    <Mat>
      <section className={`${sheet.sheet} ${styles.list}`}>
        <h1>Your orders</h1>
        {orders.length === 0 ? (
          <>
            <p>No orders in this browser yet.</p>
            <Link className={sheet.primary} href="/usd">
              See the papers
            </Link>
          </>
        ) : (
          <ul>
            {orders.map((order) => (
              <li key={order.id}>
                <Link href={`/orders/${order.id}`} prefetch={false}>
                  {findPaper(order.paperSlug)?.name ?? order.paperSlug}
                </Link>
                <span className={styles.amount}>
                  <Money amount={order.amount} currency={order.currency} />
                </span>
                <span className={styles.when}>
                  <Time iso={order.createdAt.toISOString()} />
                </span>
                <span className={styles.status}>{statuses[orderState(order)]}</span>
              </li>
            ))}
          </ul>
        )}
        <p className={sheet.quiet}>
          There are no accounts here. Orders belong to this browser and stay for 30 days, or until
          you clear its cookies.
        </p>
      </section>
    </Mat>
  );
}
