'use client';

import { useSyncExternalStore } from 'react';
import { formatMoney, type Currency } from '@/lib/money';

// Neither value changes while a page is open. The server snapshot covers the first paint.
const subscribe = () => () => {};
const useLocale = () =>
  useSyncExternalStore(
    subscribe,
    () => navigator.language,
    () => 'en',
  );
const useTimeZone = () =>
  useSyncExternalStore(
    subscribe,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => 'UTC',
  );

export function Money({ amount, currency }: { amount: number; currency: Currency }) {
  return formatMoney(amount, currency, useLocale());
}

export function Time({ iso }: { iso: string }) {
  const format = new Intl.DateTimeFormat(useLocale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: useTimeZone(),
    timeZoneName: 'short',
  });
  return <time dateTime={iso}>{format.format(new Date(iso))}</time>;
}
