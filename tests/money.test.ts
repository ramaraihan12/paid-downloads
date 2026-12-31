import { expect, test } from 'vitest';
import { formatMoney } from '@/lib/money';

test('dollars and euros have two decimals', () => {
  expect(formatMoney(400, 'USD')).toBe('$4.00');
  expect(formatMoney(380, 'EUR')).toBe('€3.80');
});

test('yen has none', () => {
  expect(formatMoney(600, 'JPY')).toBe('¥600');
});

test('the locale decides the separators and the position of the symbol', () => {
  // The space before the symbol is a no-break space.
  expect(formatMoney(380, 'EUR', 'de')).toBe('3,80\u00a0€');
});
