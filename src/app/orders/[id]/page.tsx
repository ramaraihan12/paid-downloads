import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BuyForm } from '@/components/buy-form';
import { Corner } from '@/components/corner';
import { Money, Time } from '@/components/local';
import { Mat } from '@/components/mat';
import styles from '@/components/orders.module.css';
import sheet from '@/components/sheet.module.css';
import { findPaper } from '@/lib/catalog';
import { getOrder } from '@/lib/orders';
import { readSession } from '@/lib/session';

export const metadata: Metadata = { title: 'Your order', robots: { index: false } };

const headings = {
  pending: 'This order is not paid yet',
  paid: 'Your paper is ready',
  failed: 'The payment was declined',
};

export default async function OrderPage({ params, searchParams }: PageProps<'/orders/[id]'>) {
  const [{ id }, { unavailable }] = await Promise.all([params, searchParams]);
  const session = await readSession();
  const order = session && (await getOrder(id, session));
  if (!order) notFound();
  const paper = findPaper(order.paperSlug);

  return (
    <Mat>
      <div className={styles.order}>
        <section className={sheet.sheet}>
          <h1>{headings[order.status]}</h1>
          <dl className={sheet.facts}>
            <div>
              <dt>Paper</dt>
              <dd>{paper?.name ?? order.paperSlug}</dd>
            </div>
            <div>
              <dt>Price</dt>
              <dd>
                <Money amount={order.amount} currency={order.currency} />
              </dd>
            </div>
            <div>
              <dt>Ordered</dt>
              <dd>
                <Time iso={order.createdAt.toISOString()} />
              </dd>
            </div>
            {order.paidAt && (
              <div>
                <dt>Paid</dt>
                <dd>
                  <Time iso={order.paidAt.toISOString()} />
                </dd>
              </div>
            )}
            <div>
              <dt>Order</dt>
              <dd>{order.id}</dd>
            </div>
          </dl>
          {order.status === 'paid' && (
            <>
              {unavailable && (
                <p role="alert">
                  The file could not be fetched just now. Your order is safe, so try again in a few
                  minutes.
                </p>
              )}
              {/* A Link would prefetch the file and spend one of the visitor's downloads. */}
              <a className={sheet.primary} href={`/orders/${order.id}/download`}>
                Download PDF
              </a>
              <p>The link works for 60 seconds. Come back here for a new one.</p>
            </>
          )}
          {order.status === 'pending' && order.checkoutUrl && (
            <a className={sheet.primary} href={order.checkoutUrl}>
              Continue to payment
            </a>
          )}
          {order.status === 'failed' && (
            <>
              <p>Nothing was charged. You can order the same paper again.</p>
              {paper && <BuyForm paper={paper} currency={order.currency} label="Buy again" />}
            </>
          )}
        </section>
        {paper && <Corner slug={paper.slug} className={styles.corner} />}
      </div>
      <Link className={styles.back} href="/orders" prefetch={false}>
        All your orders
      </Link>
    </Mat>
  );
}
