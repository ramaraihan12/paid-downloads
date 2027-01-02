import { createHash, randomUUID } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { GET } from '@/app/orders/[id]/download/route';
import { papers } from '@/lib/catalog';
import { applyPaymentEvent, createOrder, listOrders } from '@/lib/orders';
import { requestCopy } from '@/lib/copy-queue';
import { takeTokens } from '@/lib/rate-limit';
import { presignCopy } from '@/lib/storage';

const browser = vi.hoisted(() => ({ session: undefined as string | undefined }));
const copies = vi.hoisted(() => new Set<string>());

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => browser.session && { value: browser.session } }),
}));

vi.mock('@/lib/storage', () => ({
  presignCopy: vi.fn(async (id: string) =>
    copies.has(id) ? `https://files.test/${id}.pdf?signed` : undefined,
  ),
}));

vi.mock('@/lib/copy-queue', () => ({
  requestCopy: vi.fn(async ({ orderId }: { orderId: string }) => {
    copies.add(orderId);
    return 'made';
  }),
}));

// The real limiter, watched. Running it dry here would eat into the shop's shared daily count.
vi.mock('@/lib/rate-limit', { spy: true });

let headers: Headers;

beforeEach(() => {
  browser.session = randomUUID();
  headers = new Headers({ 'x-vercel-forwarded-for': randomUUID() });
  vi.clearAllMocks();
});

const download = (id: string) =>
  GET(new Request(`http://shop.test/orders/${id}/download`, { headers }), {
    params: Promise.resolve({ id }),
  });

async function newOrder(type?: 'payment.succeeded' | 'payment.failed', copied = true) {
  const sessionHash = createHash('sha256').update(browser.session!).digest('hex');
  await createOrder({ sessionHash, paper: papers[1]!, currency: 'USD' });
  const { id, providerPaymentId, amount, currency } = (await listOrders(sessionHash))[0]!;
  if (type) {
    const event = { id: randomUUID(), type, paymentId: providerPaymentId!, amount, currency };
    await applyPaymentEvent('testpay', event);
  }
  if (type === 'payment.succeeded' && copied) copies.add(id);
  return id;
}

test('a paid order redirects to a fresh link that nothing may cache', async () => {
  const id = await newOrder('payment.succeeded');
  const response = await download(id);
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(`https://files.test/${id}.pdf?signed`);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(presignCopy).toHaveBeenCalledTimes(1);
  expect(requestCopy).not.toHaveBeenCalled();
});

test.each([undefined, 'payment.failed'] as const)(
  'an order that is not paid gets no link (%s)',
  async (type) => {
    const id = await newOrder(type);
    const response = await download(id);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/orders/${id}`);
    expect(presignCopy).not.toHaveBeenCalled();
    expect(requestCopy).not.toHaveBeenCalled();
    expect(takeTokens).not.toHaveBeenCalled();
  },
);

test('no session, another session and a made-up order all look the same', async () => {
  const id = await newOrder('payment.succeeded');
  const answers = [];
  answers.push(await download(randomUUID()), await download('not-a-uuid'));
  browser.session = randomUUID();
  answers.push(await download(id));
  browser.session = undefined;
  answers.push(await download(id));

  for (const answer of answers) {
    expect(answer.status).toBe(404);
    expect(await answer.text()).toBe('Not found');
  }
  expect(presignCopy).not.toHaveBeenCalled();
  expect(requestCopy).not.toHaveBeenCalled();
  expect(takeTokens).not.toHaveBeenCalled();
});

test('a visitor over the limit goes to the limit page', async () => {
  const id = await newOrder('payment.succeeded');
  vi.mocked(takeTokens).mockResolvedValueOnce(false);
  const response = await download(id);
  expect(takeTokens).toHaveBeenCalledWith(headers, 'download');
  expect(response.headers.get('location')).toBe('/limit');
  expect(presignCopy).not.toHaveBeenCalled();
  expect(requestCopy).not.toHaveBeenCalled();
});

test('a missing copy is made again during the download', async () => {
  const id = await newOrder('payment.succeeded', false);
  const response = await download(id);
  expect(requestCopy).toHaveBeenCalledExactlyOnceWith({ orderId: id, paper: 'hexagon' });
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(`https://files.test/${id}.pdf?signed`);
});

test('a copy that is still in the queue sends the buyer back to the order', async () => {
  const id = await newOrder('payment.succeeded', false);
  vi.mocked(requestCopy).mockResolvedValueOnce('queued');
  const response = await download(id);
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(`/orders/${id}?preparing=1`);
  expect(response.headers.get('cache-control')).toBe('no-store');
});

test('a file that cannot be read sends the buyer back to the order', async () => {
  const id = await newOrder('payment.succeeded');
  vi.mocked(presignCopy).mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  const response = await download(id);
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(`/orders/${id}?unavailable=1`);
});

test('a copy that cannot be made sends the buyer back, and only the error name is logged', async () => {
  const id = await newOrder('payment.succeeded', false);
  const log = vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  vi.mocked(requestCopy).mockRejectedValueOnce(new TypeError('secret detail'));
  const response = await download(id);
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(`/orders/${id}?unavailable=1`);
  expect(log.mock.calls.flat().join(' ')).toMatch(/TypeError$/);
});
