export const currencies = ['USD', 'EUR', 'JPY'] as const;
export type Currency = (typeof currencies)[number];

/** Amounts are whole numbers of the smallest unit: 400 is $4.00, but ¥400. */
export function formatMoney(amount: number, currency: Currency, locale = 'en'): string {
  const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
  return format.format(amount / 10 ** decimals(currency));
}

export function decimals(currency: Currency): number {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  return format.resolvedOptions().maximumFractionDigits ?? 0;
}

/** '1.50' is 150 in USD. Undefined for anything but a plain positive amount in this currency. */
export function parseMoney(text: string, currency: Currency): number | undefined {
  const [, whole, fraction = ''] = /^(\d*)(?:\.(\d+))?$/.exec(text) ?? [];
  if (whole === undefined || fraction.length > decimals(currency)) return undefined;
  // Joined as digits, because 1.15 * 100 is not 115.
  const amount = Number(whole + fraction.padEnd(decimals(currency), '0'));
  return amount > 0 && Number.isSafeInteger(amount) ? amount : undefined;
}
