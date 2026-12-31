import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { settle } from '@/app/actions';
import { Money } from '@/components/local';
import sheet from '@/components/sheet.module.css';
import { SubmitButton } from '@/components/submit-button';
import styles from '@/components/testpay.module.css';
import { getTestPayment } from '@/lib/payments/testpay';

export const metadata: Metadata = { title: 'Test payment', robots: { index: false } };

export default async function TestPay({ params, searchParams }: PageProps<'/testpay/[id]'>) {
  const [{ id }, { undelivered }] = await Promise.all([params, searchParams]);
  const payment = await getTestPayment(id);
  if (!payment) notFound();
  const { status } = payment;
  const amount = <Money amount={payment.amount} currency={payment.currency} />;

  return (
    <div className={styles.page}>
      <p className={styles.band}>Test mode. No card, no real money.</p>
      <main id="content" tabIndex={-1} className={styles.slip}>
        <h1>
          {status === 'open' && 'Test payment'}
          {status === 'succeeded' && 'Payment approved'}
          {status === 'failed' && 'Payment declined'}
        </h1>
        <dl className={sheet.facts}>
          <div>
            <dt>For</dt>
            <dd>{payment.description}</dd>
          </div>
          <div>
            <dt>To</dt>
            <dd>Feint &amp; Margin</dd>
          </div>
          <div>
            <dt>Amount</dt>
            <dd className={styles.amount}>{amount}</dd>
          </div>
        </dl>
        <form action={settle}>
          <input type="hidden" name="payment" value={id} />
          {status === 'open' ? (
            <>
              <p>
                This page stands in for a payment company. Choose the answer it sends to the shop.
              </p>
              <SubmitButton className={sheet.primary} name="outcome" value="succeeded">
                Pay {amount}
              </SubmitButton>
              <SubmitButton className={sheet.secondary} name="outcome" value="failed">
                Decline payment
              </SubmitButton>
            </>
          ) : (
            <>
              <p role={undelivered ? 'alert' : undefined}>
                {undelivered
                  ? 'The shop did not confirm this result, so your order has not changed yet. Send it again.'
                  : 'This payment is finished. Sending the result again does not charge or change anything twice.'}
              </p>
              <SubmitButton className={sheet.primary} name="outcome" value={status}>
                Send the result again
              </SubmitButton>
            </>
          )}
        </form>
        <Link className={styles.back} href={`/orders/${payment.reference}`} prefetch={false}>
          Back to your order
        </Link>
      </main>
    </div>
  );
}
