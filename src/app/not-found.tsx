import type { Metadata } from 'next';
import Link from 'next/link';
import { Notice } from '@/components/notice';
import styles from '@/components/sheet.module.css';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <Notice title="Page not found">
      <p>
        There is nothing at this address. If you were looking for an order, open it in the browser
        you bought it with.
      </p>
      <Link className={styles.primary} href="/usd">
        See the papers
      </Link>
    </Notice>
  );
}
