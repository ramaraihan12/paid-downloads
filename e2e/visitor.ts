import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test as base, expect, type Download, type Locator, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

export { expect };

/** The shop allows ten orders an hour per address, so every test visits from a new one. */
export const test = base.extend({
  // eslint-disable-next-line no-empty-pattern -- Playwright insists on a destructured argument.
  extraHTTPHeaders: async ({}, provide) => {
    const address = [10, randomInt(256), randomInt(256), randomInt(256)].join('.');
    await provide({ 'x-vercel-forwarded-for': address });
  },
});

export const heading = (page: Page) => page.getByRole('heading', { level: 1 });

export async function buy(page: Page, answer: RegExp = /^Pay /, currency = 'usd') {
  await page.goto(`/${currency}/papers/isometric`);
  await page.getByRole('button', { name: /^Buy for / }).click();
  await expect(page.getByText('Test mode. No card, no real money.')).toBeVisible();
  await page.getByRole('button', { name: answer }).click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
}

/** Leaves the page on the test provider. Without an amount it asks for whatever is left. */
export async function askRefund(page: Page, amount?: string) {
  if (amount) await page.getByLabel(/^Amount in /).fill(amount);
  await page.getByRole('button', { name: 'Ask for a refund' }).click();
  await page.waitForURL(/\/testpay\//);
}

export async function answerRefund(page: Page, answer: 'Approve' | 'Refuse') {
  await page.getByRole('button', { name: `${answer} refund of ` }).click();
  await page.waitForURL(/\/orders\//);
}

/** Call it on the page of the order, whose number has to be in the file. */
export async function expectPdf(page: Page, open: () => Promise<void>) {
  const order = new URL(page.url()).pathname.split('/').pop();
  let download!: Download;
  // On AWS the first click can come before the copy is made, and the page says to try again.
  await expect(async () => {
    [download] = await Promise.all([page.waitForEvent('download', { timeout: 5_000 }), open()]);
  }).toPass();
  expect(download.suggestedFilename()).toBe('isometric.pdf');
  const file = await PDFDocument.load(await readFile(await download.path()));
  expect(file.getSubject()).toBe(`Order ${order}`);
}

export async function tabTo(page: Page, target: Locator, stops = 30) {
  // Safari's Tab key passes over links unless Option is held down, and Playwright's WebKit follows
  // that only on a Mac. So there the test puts the focus on a link itself.
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  if (webkit && (await target.evaluate((element) => element.tagName === 'A'))) {
    return target.focus();
  }
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error('Tab never reached the element');
}

export async function expectFits(page: Page) {
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(heading(page)).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
}
