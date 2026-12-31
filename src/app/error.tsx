'use client';

import { Notice } from '@/components/notice';
import styles from '@/components/sheet.module.css';

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <Notice title="This page did not load">
      <p>Something failed on our side. Your orders are still there, so it is safe to try again.</p>
      <button className={styles.primary} type="button" onClick={() => retry()}>
        Try again
      </button>
    </Notice>
  );
}
