import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { send, settle } from '@/app/actions';
import { Details, Latest, MessageForm } from '@/components/keep-place';
import { Money } from '@/components/local';
import sheet from '@/components/sheet.module.css';
import { SubmitButton } from '@/components/submit-button';
import styles from '@/components/testpay.module.css';
import type { Currency } from '@/lib/money';
import {
  getTestPayment,
  listTestDeliveries,
  listTestRefunds,
  type Fault,
  type TestDelivery,
} from '@/lib/payments/testpay';

export const metadata: Metadata = { title: 'Test payment', robots: { index: false } };

const refundStatuses = { open: 'Waiting', succeeded: 'Approved', failed: 'Refused' };

const sent = {
  'payment.succeeded': 'Payment approved',
  'payment.failed': 'Payment declined',
  'refund.succeeded': 'Refund approved',
  'refund.failed': 'Refund refused',
};

const broken: [fault: Fault, label: string, effect: string][] = [
  ['burst', 'Send it three times at once', 'The shop should count it once.'],
  ['contradiction', 'Send a late failure', 'The success should win, whichever arrives first.'],
  ['wrong-amount', 'Send the wrong amount', 'The shop should refuse it and leave the order alone.'],
  ['forged', 'Forge the signature', 'The shop should turn it away without reading it.'],
];

function reply({ answer, outcome }: TestDelivery): string {
  if (outcome === 'applied') return 'The shop updated the order.';
  if (outcome === 'duplicate') return 'The shop had seen it before, so nothing changed.';
  if (outcome === 'ignored') return 'The shop already had its answer, so nothing changed.';
  if (outcome === 'rejected') return 'The shop refused it, because the amount is wrong.';
  if (answer === null) return 'It got lost, so the shop never answered.';
  if (answer === 400) return 'The shop turned it away, because the signature is wrong.';
  return 'Something failed at the shop, so nothing changed.';
}

export default async function TestPay({ params, searchParams }: PageProps<'/testpay/[id]'>) {
  const [{ id }, { undelivered }] = await Promise.all([params, searchParams]);
  const payment = await getTestPayment(id);
  if (!payment) notFound();
  const [refunds, [latest, ...earlier]] = await Promise.all([
    listTestRefunds(id),
    listTestDeliveries(id),
  ]);
  const { status, currency } = payment;
  const amount = <Money amount={payment.amount} currency={currency} />;
  const open = refunds.filter((refund) => refund.status === 'open');
  const finished = [
    { ...payment, name: 'Payment' },
    ...refunds.map((refund) => ({ ...refund, name: 'Refund' })),
  ].filter((subject) => subject.status !== 'open');

  return (
    <div className={styles.page}>
      <p className={styles.band}>Test mode. No card, no real money.</p>
      <main id="content" tabIndex={-1} className={styles.slips}>
        <section className={styles.slip}>
          <h1>
            {status === 'open' && 'Test payment'}
            {status === 'failed' && 'Payment declined'}
            {status === 'succeeded' && (open.length > 0 ? 'Refund request' : 'Payment approved')}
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
            {refunds.map((refund) => (
              <div key={refund.id}>
                <dt>
                  Refund of <Money amount={refund.amount} currency={currency} />
                </dt>
                <dd>{refundStatuses[refund.status]}</dd>
              </div>
            ))}
          </dl>
          {undelivered && (
            <p role="alert">
              The shop did not confirm this result, so your order has not changed yet. Send it
              again.
            </p>
          )}
          {status === 'open' && (
            <>
              <p>
                This page stands in for a payment company. Choose the answer it sends to the shop.
              </p>
              <Answer subject={id} approve={<>Pay {amount}</>} refuse="Decline payment" />
            </>
          )}
          {open.map((refund) => {
            const back = <Money amount={refund.amount} currency={currency} />;
            return (
              <div key={refund.id} className={styles.request}>
                <p>The shop asks this payment company to return {back}. Choose the answer.</p>
                <Answer
                  subject={refund.id}
                  approve={<>Approve refund of {back}</>}
                  refuse={<>Refuse refund of {back}</>}
                />
              </div>
            );
          })}
          <Link className={styles.back} href={`/orders/${payment.reference}`} prefetch={false}>
            Back to your order
          </Link>
        </section>
        {finished.length > 0 && (
          <section className={styles.slip}>
            <h2>Messages to the shop</h2>
            {latest && (
              <Latest id={latest.id}>
                <Delivery delivery={latest} currency={currency} />
              </Latest>
            )}
            <p>
              The shop only learns a result from these messages. Repeat one, or break one, and see
              what it answers.
            </p>
            {finished.map((subject) => (
              <MessageForm key={subject.id} action={send}>
                <input type="hidden" name="subject" value={subject.id} />
                <h3 id={subject.id}>
                  {subject.name} of <Money amount={subject.amount} currency={currency} />
                </h3>
                <SubmitButton
                  className={sheet.secondary}
                  name="fault"
                  value="again"
                  aria-describedby={subject.id}
                >
                  Send it again
                </SubmitButton>
                <Details id={subject.id}>
                  <summary aria-describedby={subject.id}>Send a broken one</summary>
                  {broken.map(
                    ([fault, label, effect]) =>
                      (fault !== 'contradiction' || subject.status === 'succeeded') && (
                        <div key={fault}>
                          <SubmitButton
                            className={sheet.secondary}
                            name="fault"
                            value={fault}
                            aria-describedby={`${subject.id} ${subject.id}-${fault}`}
                          >
                            {label}
                          </SubmitButton>
                          <p id={`${subject.id}-${fault}`}>{effect}</p>
                        </div>
                      ),
                  )}
                </Details>
              </MessageForm>
            ))}
            {earlier.length > 0 && (
              <>
                <h3>Earlier messages</h3>
                <ol className={styles.earlier}>
                  {earlier.map((delivery) => (
                    <li key={delivery.id}>
                      <Delivery delivery={delivery} currency={currency} />
                    </li>
                  ))}
                </ol>
              </>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

type AnswerProps = { subject: string; approve: React.ReactNode; refuse: React.ReactNode };

function Answer({ subject, approve, refuse }: AnswerProps) {
  return (
    <form action={settle}>
      <input type="hidden" name="subject" value={subject} />
      <SubmitButton className={sheet.primary} name="outcome" value="succeeded">
        {approve}
      </SubmitButton>
      <SubmitButton className={sheet.secondary} name="outcome" value="failed">
        {refuse}
      </SubmitButton>
      <label className={styles.lose}>
        <input type="checkbox" name="lose" />
        Lose the message on its way to the shop
      </label>
    </form>
  );
}

function Delivery({ delivery, currency }: { delivery: TestDelivery; currency: Currency }) {
  return (
    <>
      <p>
        <strong>
          {sent[delivery.type]}, <Money amount={delivery.amount} currency={currency} />
        </strong>
      </p>
      <p>{reply(delivery)}</p>
    </>
  );
}
