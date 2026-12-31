import type { Metadata } from 'next';
import Link from 'next/link';
import { Notice } from '@/components/notice';
import styles from '@/components/sheet.module.css';

export const metadata: Metadata = { title: 'Limit reached', robots: { index: false } };

export default function Limit() {
  return (
    <Notice title="That is enough for now">
      <p>
        This demo limits orders, payments, refunds and downloads, per visitor each hour and for the
        whole shop each day. Try again in an hour. If it still says no, the shop opens again at
        midnight UTC.
      </p>
      <Link className={styles.primary} href="/orders" prefetch={false}>
        Go to your orders
      </Link>
    </Notice>
  );
}
