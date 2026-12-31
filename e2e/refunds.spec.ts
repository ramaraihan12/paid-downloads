import postgres from 'postgres';
import { answerRefund, askRefund, buy, expect, expectFits, expectPdf } from './visitor';
import { heading, tabTo, test } from './visitor';

const amount = /^Amount in /;

test('returns the whole price and closes the download', async ({ page }) => {
  await buy(page);
  const order = page.url();
  await askRefund(page);
  await expect(heading(page)).toHaveText('Refund request');

  await page.goto(order);
  await expect(heading(page)).toHaveText('Waiting for the refund');
  await expect(page.getByRole('link', { name: 'Download PDF' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Open the test provider' }).click();
  await answerRefund(page, 'Approve');

  await expect(heading(page)).toHaveText('This order is refunded');
  await expect(page.getByText('Returned', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download PDF' })).toHaveCount(0);
  await expect(page.getByLabel(amount)).toHaveCount(0);

  await page.goto(`${order}/download`);
  await expect(heading(page)).toHaveText('This order is refunded');
  await page.goto('/orders');
  await expect(page.getByRole('listitem').filter({ hasText: 'Isometric grid' })).toHaveText(
    /Refunded/,
  );
});

test('returns a part, keeps the download, then returns the rest', async ({ page }) => {
  await buy(page);
  await askRefund(page, '1.50');
  await answerRefund(page, 'Approve');
  await expect(heading(page)).toHaveText('Your paper is ready');
  await expectPdf(page, () => page.getByRole('link', { name: 'Download PDF' }).click());

  await expect(page.getByLabel(amount)).toHaveValue('2.50');
  await askRefund(page);
  // The older messages must not pull a phone past the buttons.
  await expect(page.getByRole('button', { name: 'Approve refund of $2.50' })).toBeInViewport();
  await expect(page.getByRole('status')).not.toBeFocused();
  await answerRefund(page, 'Approve');
  await expect(heading(page)).toHaveText('This order is refunded');
});

test('explains an amount that is too high', async ({ page }) => {
  await buy(page);
  for (const typed of ['4.01', '4.01', '0']) {
    await page.getByLabel(amount).fill(typed);
    await page.getByRole('button', { name: 'Ask for a refund' }).click();
    await page.waitForURL(/\?refund=invalid$/);
    await expect(page.getByRole('alert').filter({ hasText: 'Enter' })).toHaveText(
      'Enter an amount from $0.01 to $4.00.',
    );
    await expect(page.getByLabel(amount)).toHaveAccessibleDescription(
      /^Enter an amount from \$0\.01 to \$4\.00\. Up to \$4\.00\./,
    );
    await expect(page.getByLabel(amount)).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel(amount)).toBeFocused();
    // The page has answered once the field is back to what is left.
    await expect(page.getByLabel(amount)).toHaveValue('4.00');
  }
  await expect(page.getByText('Refund of')).toHaveCount(0);
});

test('opens the download again after a refused refund', async ({ page }) => {
  await buy(page);
  await askRefund(page);
  await answerRefund(page, 'Refuse');
  await expect(heading(page)).toHaveText('Your paper is ready');
  await expect(page.getByText('Refused', { exact: true })).toBeVisible();
  await expectPdf(page, () => page.getByRole('link', { name: 'Download PDF' }).click());
});

test('catches up when a lost message is sent again', async ({ page }) => {
  await page.goto('/usd/papers/isometric');
  await page.getByRole('button', { name: 'Buy for $4.00' }).click();
  await page.getByLabel('Lose the message on its way to the shop').check();
  await page.getByRole('button', { name: 'Pay $4.00' }).click();
  await page.waitForURL(/\/orders\//);
  const order = page.url();
  await expect(heading(page)).toHaveText('This order is not paid yet');
  await expect(page.getByText('the shop has not heard about it yet')).toBeVisible();

  await page.getByRole('link', { name: 'Continue to payment' }).click();
  await expect(page.getByRole('status')).toHaveText(/It got lost, so the shop never answered\./);
  await page.getByRole('button', { name: 'Send it again' }).click();
  await expect(page.getByRole('status')).toHaveText(/The shop updated the order\./);
  await page.goto(order);
  await expect(heading(page)).toHaveText('Your paper is ready');

  await askRefund(page);
  await page.getByLabel('Lose the message on its way to the shop').check();
  await answerRefund(page, 'Approve');
  await expect(heading(page)).toHaveText('Waiting for the refund');
  await page.getByRole('link', { name: 'Open the test provider' }).click();
  await page.getByRole('button', { name: 'Send it again' }).last().click();
  await expect(page.getByRole('status')).toHaveText(/Refund approved, \$4\.00.*updated the order/);
  await page.goto(order);
  await expect(heading(page)).toHaveText('This order is refunded');
});

test('says so when the provider has already returned the money', async ({ page }) => {
  await buy(page);
  const order = page.url();
  await askRefund(page);
  await page.getByLabel('Lose the message on its way to the shop').check();
  await answerRefund(page, 'Approve');
  await page.getByRole('link', { name: 'Open the test provider' }).click();
  await page.getByText('Send a broken one').last().click();
  await page.getByRole('button', { name: 'Send a late failure' }).last().click();
  await expect(page.getByRole('status')).toHaveText(/Refund refused, \$4\.00.*updated the order/);

  await page.goto(order);
  await page.getByRole('button', { name: 'Ask for a refund' }).click();
  await expect(page.getByText('does not have that much left to return')).toBeVisible();

  await page.getByRole('link', { name: 'Open the test provider' }).click();
  await page.getByRole('button', { name: 'Send it again' }).last().click();
  await expect(page.getByRole('status')).toHaveText(/Refund approved, \$4\.00.*updated the order/);
  await page.goto(order);
  await expect(heading(page)).toHaveText('This order is refunded');
});

test('does not refund a second amount from a form that was already sent', async ({ page }) => {
  await buy(page);
  const order = page.url();
  const request = page.locator('input[name="request"]');
  const used = await request.inputValue();
  await askRefund(page, '1.00');

  await page.goto(order);
  await request.evaluate((input: HTMLInputElement, value) => (input.value = value), used);
  await page.getByLabel(amount).fill('2.00');
  await page.getByRole('button', { name: 'Ask for a refund' }).click();
  await expect(page.getByText('already sent with another amount')).toBeVisible();
  await expect(page.getByText('Refund of')).toHaveCount(1);
});

test('picks up a refund that never reached the provider', async ({ page }) => {
  await buy(page);
  const order = page.url();
  await askRefund(page, '1.00');

  // Nothing on the page can break the connection at that moment, so the test forgets the answer.
  process.loadEnvFile('.env');
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const id = order.split('/').pop()!;
  await sql`update refunds set provider_refund_id = null where order_id = ${id}`;
  await sql.end();

  await page.goto(order);
  await expect(page.getByText('The refund of $1.00 never reached')).toBeVisible();
  await page.getByRole('button', { name: 'Ask again' }).click();
  await page.waitForURL(/\/testpay\//);
  await answerRefund(page, 'Approve');
  await expect(page.getByText('Returned', { exact: true })).toHaveCount(1);
  await expect(page.getByLabel(amount)).toHaveValue('3.00');
});

test('answers every broken message and leaves the order alone', async ({ page }) => {
  await buy(page);
  const order = page.url();
  await page.getByRole('link', { name: 'Open the test provider' }).click();
  await page.getByText('Send a broken one').click();

  const answers: [button: string, sent: string, answer: RegExp][] = [
    ['Send it three times at once', 'Payment approved, $4.00', /had seen it before/],
    ['Send a late failure', 'Payment declined, $4.00', /already had its answer/],
    ['Send the wrong amount', 'Payment approved, $4.01', /the amount is wrong/],
    ['Forge the signature', 'Payment approved, $4.00', /the signature is wrong/],
  ];
  for (const [button, sent, answer] of answers) {
    await page.getByRole('button', { name: button }).click();
    await expect(page.getByRole('status')).toHaveText(answer);
    await expect(page.getByRole('status')).toContainText(sent);
  }
  // The purchase itself, three at once, and one of each other kind. The newest is the status.
  await expect(page.getByRole('listitem')).toHaveCount(6);

  await page.goto(order);
  await expect(heading(page)).toHaveText('Your paper is ready');
  await expect(page.getByLabel(amount)).toHaveValue('4.00');
});

test('refunds with the keyboard alone', async ({ page }) => {
  await buy(page);
  await tabTo(page, page.getByLabel(amount));
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('1.50');
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/testpay\//);

  await tabTo(page, page.getByRole('button', { name: 'Approve refund of $1.50' }));
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/orders\//);
  await expect(page.getByLabel(amount)).toHaveValue('2.50');

  await tabTo(page, page.getByRole('link', { name: 'Open the test provider' }));
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/testpay\//);
  await tabTo(page, page.getByRole('button', { name: 'Send it again' }).last());
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toHaveText(/had seen it before/);
  await expect(page.getByRole('status')).toBeFocused();
});

test('refunds yen in whole yen', async ({ page }) => {
  await buy(page, /^Pay ¥600$/, 'jpy');
  await expect(page.getByLabel('Amount in JPY')).toHaveValue('600');
  await page.getByLabel(amount).fill('1.5');
  await page.getByRole('button', { name: 'Ask for a refund' }).click();
  await expect(page.getByText('Enter an amount from ¥1 to ¥600.')).toBeVisible();

  await askRefund(page, '200');
  await page.getByRole('button', { name: 'Approve refund of ¥200' }).click();
  await expect(page.getByLabel(amount)).toHaveValue('400');
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('still refunds', async ({ page }) => {
    await buy(page);
    await page.getByLabel(amount).fill('5');
    await page.getByRole('button', { name: 'Ask for a refund' }).click();
    await expect(page.getByRole('alert')).toHaveText('Enter an amount from $0.01 to $4.00.');
    await askRefund(page);
    await answerRefund(page, 'Approve');
    await expect(heading(page)).toHaveText('This order is refunded');
  });
});

test('fits a 360 px screen with everything on it', async ({ page }) => {
  await buy(page);
  const order = page.url();
  await askRefund(page, '1.50');
  await answerRefund(page, 'Approve');
  await askRefund(page, '1.00');
  await page.goto(`${order}?refund=invalid`);
  await expect(page.getByRole('link', { name: 'Open the test provider' })).toBeVisible();
  await expectFits(page);

  await page.getByRole('link', { name: 'Open the test provider' }).click();
  await page.waitForURL(/\/testpay\//);
  await page.getByText('Send a broken one').first().click();
  await page.getByRole('button', { name: 'Send it three times at once' }).first().click();
  await expect(page.getByRole('status')).toHaveText(/had seen it before/);
  await expectFits(page);
});
