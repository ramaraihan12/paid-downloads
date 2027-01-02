import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BuyForm } from '@/components/buy-form';
import { Corner } from '@/components/corner';
import { Money, Time } from '@/components/local';
import { Mat } from '@/components/mat';
import styles from '@/components/orders.module.css';
import { RefundForm, RetryRefund } from '@/components/refund-form';
import sheet from '@/components/sheet.module.css';
import { findPaper } from '@/lib/catalog';
import { canDownload, getOrder, listRefunds, orderState } from '@/lib/orders';
import { readSession } from '@/lib/session';

export const metadata: Metadata = { title: 'Your order', robots: { index: false } };

const headings = {
  pending: 'This order is not paid yet',
  failed: 'The payment was declined',
  paid: 'Your paper is ready',
  'partly-refunded': 'Your paper is ready',
  refunding: 'Waiting for the refund',
  refunded: 'This order is refunded',
};

const refundStatuses = { pending: 'Waiting', succeeded: 'Returned', failed: 'Refused' };

export default async function OrderPage({ params, searchParams }: PageProps<'/orders/[id]'>) {
  const [{ id }, { unavailable, preparing, refund: refundError }] = await Promise.all([
    params,
    searchParams,
  ]);
  const session = await readSession();
  const order = session && (await getOrder(id, session));
  if (!order) notFound();
  const paper = findPaper(order.paperSlug);
  const state = orderState(order);
  const refunds = await listRefunds(order.id);
  const waiting = refunds.filter((refund) => refund.status === 'pending');
  const asked = waiting.some((refund) => refund.providerRefundId);

  return (
    <Mat>
      <div className={styles.order}>
        <section className={sheet.sheet}>
          <h1>{headings[state]}</h1>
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
            {refunds.map((refund) => (
              <div key={refund.id}>
                <dt>
                  Refund of <Money amount={refund.amount} currency={order.currency} />
                </dt>
                <dd>{refundStatuses[refund.status]}</dd>
              </div>
            ))}
            <div>
              <dt>Order</dt>
              <dd>{order.id}</dd>
            </div>
          </dl>
          {canDownload(order) && (
            <>
              {unavailable && (
                <p role="alert">
                  The file could not be fetched just now. Your order is safe, so try again in a few
                  minutes.
                </p>
              )}
              {preparing && (
                <p role="status">Your copy is still being made. Try again in a few seconds.</p>
              )}
              {/* A Link would prefetch the file and spend one of the visitor's downloads. */}
              <a className={sheet.primary} href={`/orders/${order.id}/download`}>
                Download PDF
              </a>
              <p>The link works for 60 seconds. Come back here for a new one.</p>
              <p>Your copy has this order number at the bottom of each page.</p>
            </>
          )}
          {state === 'pending' && order.checkoutUrl && (
            <>
              <a className={sheet.primary} href={order.checkoutUrl}>
                Continue to payment
              </a>
              <p>
                Already approved it? Then the shop has not heard about it yet. Open the payment
                again and send the message once more.
              </p>
            </>
          )}
          {state === 'refunding' && (
            <p>The whole price is on its way back, so the download is closed for now.</p>
          )}
          {state === 'refunded' && <p>The whole price was returned, so the download is closed.</p>}
          {asked && order.checkoutUrl && (
            <>
              <p>The shop has not heard back about the refund yet.</p>
              <a
                className={state === 'refunding' ? sheet.primary : sheet.secondary}
                href={order.checkoutUrl}
              >
                Open the test provider
              </a>
            </>
          )}
          {waiting
            .filter((refund) => !refund.providerRefundId)
            .map((refund) => (
              <RetryRefund key={refund.id} order={order} refund={refund} />
            ))}
          {order.status === 'paid' && <RefundForm order={order} error={refundError?.toString()} />}
          {state === 'failed' && (
            <>
              <p>Nothing was charged. You can order the same paper again.</p>
              {paper && <BuyForm paper={paper} currency={order.currency} label="Buy again" />}
            </>
          )}
        </section>
        {paper && <Corner slug={paper.slug} className={styles.corner} />}
      </div>
      <div className={styles.links}>
        <Link className={styles.back} href="/orders" prefetch={false}>
          All your orders
        </Link>
        {state !== 'pending' && !asked && order.checkoutUrl && (
          <a className={styles.back} href={order.checkoutUrl}>
            Open the test provider
          </a>
        )}
      </div>
    </Mat>
  );
}
