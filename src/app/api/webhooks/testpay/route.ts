import { after } from 'next/server';
import { requestCopy } from '@/lib/copy-queue';
import { applyPaymentEvent, findOrderByPayment, UnknownPaymentError } from '@/lib/orders';
import { InvalidSignatureError } from '@/lib/payments/provider';
import { testpay } from '@/lib/payments/testpay';

const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request): Promise<Response> {
  const body = await readBody(request);
  if (body === undefined) return new Response('Body too large', { status: 413 });
  try {
    const event = await testpay.verifyWebhook(body, request.headers);
    const outcome = await applyPaymentEvent('testpay', event);
    if (event.type === 'payment.succeeded' && outcome === 'applied') {
      after(() => prepareCopy(event.paymentId));
    }
    return Response.json({ outcome });
  } catch (error) {
    if (error instanceof InvalidSignatureError) {
      return new Response('Invalid signature', { status: 400 });
    }
    // Not a 2xx, so the provider tries again: the event may have arrived before the order was saved.
    if (error instanceof UnknownPaymentError) {
      return new Response('Unknown payment', { status: 404 });
    }
    throw error;
  }
}

/** A copy that fails here is made when the buyer downloads it, so nothing is lost. */
async function prepareCopy(paymentId: string): Promise<void> {
  try {
    const order = await findOrderByPayment('testpay', paymentId);
    if (order) await requestCopy({ orderId: order.id, paper: order.paperSlug });
  } catch (error) {
    console.error('no personal copy yet:', error instanceof Error ? error.name : error);
  }
}

/** Stops reading at the limit, because Content-Length can be missing. */
async function readBody(request: Request): Promise<string | undefined> {
  // Node can iterate over the stream, the DOM types just do not say so.
  const stream = request.body as AsyncIterable<Uint8Array> | null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream ?? []) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}
