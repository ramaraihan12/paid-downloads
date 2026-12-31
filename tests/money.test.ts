import { expect, test } from 'vitest';
import { decimals, formatMoney, parseMoney } from '@/lib/money';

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

test.each([
  ['1.50', 'USD', 150],
  ['1.5', 'EUR', 150],
  ['1.15', 'USD', 115],
  ['4', 'USD', 400],
  ['.5', 'USD', 50],
  ['0.01', 'USD', 1],
  ['600', 'JPY', 600],
] as const)('%s in %s is read exactly', (text, currency, amount) => {
  expect(parseMoney(text, currency)).toBe(amount);
});

test.each([
  '',
  '.',
  '0',
  '0.00',
  '-1',
  '+1',
  '1.005',
  '1.',
  '1e2',
  '1,50',
  ' 1',
  '1\n',
  'NaN',
  '9'.repeat(17),
])('%j is not an amount', (text) => {
  expect(parseMoney(text, 'USD')).toBeUndefined();
});

test('yen cannot be split', () => {
  expect(parseMoney('1.5', 'JPY')).toBeUndefined();
  expect((['USD', 'EUR', 'JPY'] as const).map(decimals)).toEqual([2, 2, 0]);
});
