import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';

async function buy(page: Page, answer: RegExp = /^Pay /) {
  await page.goto('/usd/papers/isometric');
  await page.getByRole('button', { name: 'Buy for $4.00' }).click();
  await expect(page.getByText('Test mode. No card, no real money.')).toBeVisible();
  await page.getByRole('button', { name: answer }).click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
}

async function expectPdf(page: Page, open: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent('download'), open()]);
  expect(download.suggestedFilename()).toBe('isometric.pdf');
  expect((await readFile(await download.path())).subarray(0, 4).toString()).toBe('%PDF');
}

test('buys a paper and downloads the file', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Isometric grid' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Isometric grid');

  await buy(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your paper is ready');
  await expectPdf(page, () => page.getByRole('link', { name: 'Download PDF' }).click());

  await page.goto(`${page.url()}?unavailable=1`);
  await expect(page.getByText('The file could not be fetched just now.')).toBeVisible();

  await page.getByRole('link', { name: 'All your orders' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Isometric grid' })).toHaveText(/Paid/);
});

test('works with the keyboard alone', async ({ page }) => {
  const tabTo = async (target: Locator) => {
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');
      if (await target.evaluate((element) => element === document.activeElement)) return;
    }
    throw new Error('Tab never reached the element');
  };

  await page.goto('/usd');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await tabTo(page.getByRole('link', { name: 'Isometric grid' }));
  await page.keyboard.press('Enter');
  await page.waitForURL('/usd/papers/isometric');

  await tabTo(page.getByRole('button', { name: 'Buy for $4.00' }));
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/testpay\//);

  await tabTo(page.getByRole('button', { name: 'Pay $4.00' }));
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/orders\//);

  await tabTo(page.getByRole('link', { name: 'Download PDF' }));
  await expectPdf(page, () => page.keyboard.press('Enter'));
});

test('shows yen without decimals', async ({ page }) => {
  await page.goto('/usd/papers/isometric');
  await page.getByRole('link', { name: 'JPY' }).click();
  await page.waitForURL('/jpy/papers/isometric');
  await expect(page.getByRole('button', { name: 'Buy for ¥600', exact: true })).toBeVisible();
});

test('offers no download after a declined payment', async ({ page }) => {
  await buy(page, /^Decline/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('The payment was declined');
  await expect(page.getByRole('link', { name: 'Download PDF' })).toHaveCount(0);

  await page.goto(`${page.url()}/download`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('The payment was declined');
});

test('hides an order from every other browser', async ({ page, browser }) => {
  await buy(page);
  const stranger = await browser.newContext();
  const other = await stranger.newPage();
  for (const url of [page.url(), `${page.url()}/download`]) {
    expect((await other.goto(url))?.status()).toBe(404);
  }
  await other.goto('/orders');
  await expect(other.getByText('No orders in this browser yet.')).toBeVisible();
  await stranger.close();
});

test('offers to send the result again when the shop missed it', async ({ page }) => {
  await page.goto('/usd/papers/isometric');
  await page.getByRole('button', { name: 'Buy for $4.00' }).click();
  await page.waitForURL(/\/testpay\//);
  const payment = page.url();
  await page.getByRole('button', { name: 'Pay $4.00' }).click();
  await page.waitForURL(/\/orders\//);

  await page.goto(`${payment}?undelivered=1`);
  await expect(page.getByText('The shop did not confirm this result')).toBeVisible();
  await page.getByRole('button', { name: 'Send the result again' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your paper is ready');
});

test.describe('in another time zone', () => {
  test.use({ timezoneId: 'Asia/Kathmandu', locale: 'en-GB' });

  test('shows local time and local money', async ({ page }) => {
    await page.goto('/usd/papers/isometric');
    await page.getByRole('button', { name: 'Buy for US$4.00' }).click();
    await page.getByRole('link', { name: 'Back to your order' }).click();
    await expect(page.locator('time').first()).toHaveText(/GMT\+5:45$/);
    await expect(page.locator('time').first()).toHaveAttribute('datetime', /Z$/);
  });
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('still sells and delivers', async ({ page }) => {
    await buy(page);
    await expect(page.locator('time').first()).toHaveText(/UTC$/);
    await expectPdf(page, () => page.getByRole('link', { name: 'Download PDF' }).click());
  });
});

for (const path of ['/usd', '/usd/papers/log-log', '/orders', '/limit', '/nowhere']) {
  test(`fits a 360 px screen: ${path}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  });
}
