import { buy } from '@/app/actions';
import type { Paper } from '@/lib/catalog';
import type { Currency } from '@/lib/money';
import { Money } from './local';
import styles from './sheet.module.css';
import { SubmitButton } from './submit-button';

type Props = { paper: Paper; currency: Currency; label?: string };

export function BuyForm({ paper, currency, label = 'Buy' }: Props) {
  return (
    <form action={buy}>
      <input type="hidden" name="paper" value={paper.slug} />
      <input type="hidden" name="currency" value={currency} />
      <SubmitButton className={styles.primary}>
        {label} for <Money amount={paper.prices[currency]} currency={currency} />
      </SubmitButton>
    </form>
  );
}
