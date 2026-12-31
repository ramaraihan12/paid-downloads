'use server';

import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { findPaper } from '@/lib/catalog';
import { currencies, parseMoney } from '@/lib/money';
import { createOrder, getOrder, listRefunds, refundable, requestRefund } from '@/lib/orders';
import { faults, sendTestFault, settleTestSubject } from '@/lib/payments/testpay';
import { takeTokens } from '@/lib/rate-limit';
import { readSession, startSession } from '@/lib/session';

export async function buy(form: FormData): Promise<void> {
  const paper = findPaper(String(form.get('paper')));
  const currency = currencies.find((known) => known === form.get('currency'));
  if (!paper || !currency) notFound();
  if (!(await takeTokens(await headers(), 'buy'))) redirect('/limit');

  const { checkoutUrl } = await createOrder({ sessionHash: await startSession(), paper, currency });
  redirect(checkoutUrl);
}

/** The visitor plays the payment provider: `subject` is one of its payments or refunds. */
export async function settle(form: FormData): Promise<void> {
  const outcome = form.get('outcome');
  if (outcome !== 'succeeded' && outcome !== 'failed') notFound();
  if (!(await takeTokens(await headers(), 'settle'))) redirect('/limit');

  const lose = form.get('lose') === 'on';
  const result = await settleTestSubject(String(form.get('subject')), outcome, lose);
  if (!result) notFound();
  const { reference, paymentId, delivered } = result;
  redirect(delivered || lose ? `/orders/${reference}` : `/testpay/${paymentId}?undelivered=1`);
}

export async function send(form: FormData): Promise<void> {
  const fault = faults.find((known) => known === form.get('fault'));
  if (!fault) notFound();
  if (!(await takeTokens(await headers(), 'settle'))) redirect('/limit');

  const paymentId = await sendTestFault(String(form.get('subject')), fault);
  if (!paymentId) notFound();
  redirect(`/testpay/${paymentId}`);
}

export async function refund(form: FormData): Promise<void> {
  const key = String(form.get('request'));
  const text = form.get('amount');
  const sessionHash = await readSession();
  const order = sessionHash && (await getOrder(String(form.get('order')), sessionHash));
  if (!order || typeof text !== 'string') notFound();

  const amount = parseMoney(text, order.currency);
  // A form sent twice asks for money already set aside for it, which may be more than is left.
  const allowed =
    amount !== undefined &&
    (amount <= refundable(order) || (await listRefunds(order.id)).some(({ id }) => id === key));
  if (!allowed) redirect(`/orders/${order.id}?refund=invalid`);
  if (!(await takeTokens(await headers(), 'refund'))) redirect('/limit');

  const result = await requestRefund({ orderId: order.id, sessionHash, key, amount });
  if (!result) notFound();
  redirect(
    result === 'requested' && order.checkoutUrl
      ? order.checkoutUrl
      : `/orders/${order.id}?refund=${result}`,
  );
}
