import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { answerRefund, askRefund, buy, expect, heading, test } from './visitor';

const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function check(page: Page, title: string) {
  await expect(heading(page)).toHaveText(title);
  const { violations } = await new AxeBuilder({ page }).withTags(tags).analyze();
  expect(violations).toEqual([]);

  // axe cannot judge text on a gradient. Paint the mat in the colour of its lines, the hardest one
  // to read on, drop the margin rules, which no text crosses, and measure again.
  await page.evaluate(() => {
    const main = document.querySelector('main');
    for (const element of document.querySelectorAll<HTMLElement>('body *')) {
      if (getComputedStyle(element).backgroundImage === 'none') continue;
      element.style.background = element.contains(main) ? 'var(--grid)' : 'var(--paper)';
    }
    // Nor can it judge text in an SVG. A paragraph of the same colour in the same place stands in.
    for (const svg of document.querySelectorAll('svg:has(text)')) {
      const standIn = document.createElement('p');
      standIn.textContent = 'Text from the drawing';
      standIn.style.color = getComputedStyle(svg.querySelector('text')!).fill;
      svg.after(standIn);
      svg.setAttribute('style', 'display: none');
    }
  });
  // It also takes the layer that makes a whole card clickable, and the clipped part of a picture,
  // for something in front of the text.
  await page.addStyleTag({ content: '::after, img { display: none !important }' });
  const contrast = await new AxeBuilder({ page }).withRules('color-contrast').analyze();
  expect([...contrast.violations, ...contrast.incomplete]).toEqual([]);
}

const pages = {
  '/usd': 'Printable paper, in A4 and US Letter',
  '/usd/papers/isometric': 'Isometric grid',
  '/orders': 'Your orders',
  '/limit': 'That is enough for now',
  '/nowhere': 'Page not found',
};

for (const [path, title] of Object.entries(pages)) {
  test(`has no accessibility violations: ${path}`, async ({ page }) => {
    await page.goto(path);
    await check(page, title);
  });
}

test('has no accessibility violations before and after a declined payment', async ({ page }) => {
  await page.goto('/usd/papers/isometric');
  await page.getByRole('button', { name: 'Buy for $4.00' }).click();
  await check(page, 'Test payment');
  const payment = page.url();

  await page.getByRole('link', { name: 'Back to your order' }).click();
  await check(page, 'This order is not paid yet');

  await page.goto(payment);
  await page.getByRole('button', { name: 'Decline payment' }).click();
  await check(page, 'The payment was declined');
});

test('has no accessibility violations from payment to refund', async ({ page }) => {
  // Nine states, each measured twice.
  test.slow();
  await buy(page);
  const order = page.url();
  await check(page, 'Your paper is ready');

  await page.goto(`${order}?preparing=1`);
  await expect(page.getByRole('status')).toHaveText(/^Your copy is still being made\./);
  await check(page, 'Your paper is ready');

  await page.getByLabel(/^Amount in /).fill('9');
  await page.getByRole('button', { name: 'Ask for a refund' }).click();
  await expect(page.getByText('Enter an amount from')).toBeVisible();
  await check(page, 'Your paper is ready');

  await askRefund(page);
  await check(page, 'Refund request');
  await page.goto(order);
  await check(page, 'Waiting for the refund');
  await page.getByRole('link', { name: 'Open the test provider' }).click();
  await answerRefund(page, 'Refuse');
  await expect(page.getByText('Refused', { exact: true })).toBeVisible();
  await check(page, 'Your paper is ready');

  await askRefund(page);
  await answerRefund(page, 'Approve');
  await check(page, 'This order is refunded');
  await page.getByRole('link', { name: 'Open the test provider' }).click();
  await page.getByText('Send a broken one').last().click();
  await page.getByRole('button', { name: 'Forge the signature' }).click();
  await expect(page.getByRole('status')).toHaveText(/the signature is wrong/);
  await check(page, 'Payment approved');
  await page.goto('/orders');
  await check(page, 'Your orders');
});
