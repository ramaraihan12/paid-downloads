'use server';

import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { findPaper } from '@/lib/catalog';
import { currencies } from '@/lib/money';
import { createOrder } from '@/lib/orders';
import { settleTestPayment } from '@/lib/payments/testpay';
import { takeTokens } from '@/lib/rate-limit';
import { startSession } from '@/lib/session';

export async function buy(form: FormData): Promise<void> {
  const paper = findPaper(String(form.get('paper')));
  const currency = currencies.find((known) => known === form.get('currency'));
  if (!paper || !currency) notFound();
  if (!(await takeTokens(await headers(), 'buy'))) redirect('/limit');

  const { checkoutUrl } = await createOrder({ sessionHash: await startSession(), paper, currency });
  redirect(checkoutUrl);
}

export async function settle(form: FormData): Promise<void> {
  const id = String(form.get('payment'));
  const outcome = form.get('outcome');
  if (outcome !== 'succeeded' && outcome !== 'failed') notFound();
  if (!(await takeTokens(await headers(), 'settle'))) redirect('/limit');

  const result = await settleTestPayment(id, outcome);
  if (!result) notFound();
  redirect(result.delivered ? `/orders/${result.reference}` : `/testpay/${id}?undelivered=1`);
}
