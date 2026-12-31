import { randomUUID } from 'node:crypto';
import { refund } from '@/app/actions';
import { decimals } from '@/lib/money';
import { refundable, type Order, type Refund } from '@/lib/orders';
import { Money } from './local';
import styles from './orders.module.css';
import sheet from './sheet.module.css';
import { SubmitButton } from './submit-button';

/** 150 → '1.50' for USD: what a number field takes, whatever the visitor's language. */
function plain(amount: number, { currency }: Order): string {
  const digits = decimals(currency);
  return (amount / 10 ** digits).toFixed(digits);
}

export function RefundForm({ order, error }: { order: Order; error?: string }) {
  const most = refundable(order);
  const limit = <Money amount={most} currency={order.currency} />;
  const message =
    most === 0 ? (
      'Nothing is left to refund on this order.'
    ) : error === 'invalid' ? (
      <>
        Enter an amount from <Money amount={1} currency={order.currency} /> to {limit}.
      </>
    ) : error === 'refused' ? (
      'The payment provider does not have that much left to return, so nothing changed.'
    ) : (
      'This form was already sent with another amount. Check the refunds above, then ask again.'
    );
  const alert = error && (
    <p id="refund-error" role="alert" className={styles.error}>
      {message}
    </p>
  );
  if (most === 0) return alert;

  return (
    <>
      <h2>Refund</h2>
      {/* The server checks the amount and explains, in the same words in every browser. */}
      <form action={refund} noValidate className={styles.refund}>
        <input type="hidden" name="order" value={order.id} />
        <input type="hidden" name="request" value={randomUUID()} />
        <label htmlFor="amount">Amount in {order.currency}</label>
        <input
          id="amount"
          name="amount"
          type="number"
          inputMode={decimals(order.currency) ? 'decimal' : 'numeric'}
          min={plain(1, order)}
          max={plain(most, order)}
          step={plain(1, order)}
          defaultValue={plain(most, order)}
          autoFocus={!!error}
          aria-invalid={!!error}
          aria-describedby={error ? 'refund-error refund-hint' : 'refund-hint'}
        />
        {alert}
        <p id="refund-hint" className={sheet.quiet}>
          Up to {limit}. Ask for all of it and the download closes.
        </p>
        <SubmitButton className={sheet.secondary}>Ask for a refund</SubmitButton>
      </form>
    </>
  );
}

/** For a refund that never reached the provider. The same id and amount pick it up again. */
export function RetryRefund({ order, refund: { id, amount } }: { order: Order; refund: Refund }) {
  return (
    <form action={refund} className={styles.refund}>
      <input type="hidden" name="order" value={order.id} />
      <input type="hidden" name="request" value={id} />
      <input type="hidden" name="amount" value={plain(amount, order)} />
      <p>
        The refund of <Money amount={amount} currency={order.currency} /> never reached the payment
        provider.
      </p>
      <SubmitButton className={sheet.secondary}>Ask again</SubmitButton>
    </form>
  );
}
