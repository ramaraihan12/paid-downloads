import { applyPaymentEvent, UnknownPaymentError } from '@/lib/orders';
import { InvalidSignatureError } from '@/lib/payments/provider';
import { testpay } from '@/lib/payments/testpay';

const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request): Promise<Response> {
  const body = await readBody(request);
  if (body === undefined) return new Response('Body too large', { status: 413 });
  try {
    const event = await testpay.verifyWebhook(body, request.headers);
    return Response.json({ outcome: await applyPaymentEvent('testpay', event) });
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
