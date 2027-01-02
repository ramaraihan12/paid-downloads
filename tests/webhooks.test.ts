import { createHmac, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { POST } from '@/app/api/webhooks/testpay/route';
import { papers } from '@/lib/catalog';
import { requestCopy } from '@/lib/copy-queue';
import { db } from '@/lib/db';
import { orders, testpayPayments, webhookEvents } from '@/lib/db/schema';
import { createOrder, listOrders } from '@/lib/orders';
import type { PaymentEvent } from '@/lib/payments/provider';
import { getTestPayment, settleTestSubject } from '@/lib/payments/testpay';

// Next.js runs these once the answer is out. The tests run them when they want to look.
const afterwards = vi.hoisted((): (() => Promise<void>)[] => []);

vi.mock('next/server', () => ({
  after: (task: () => Promise<void>) => void afterwards.push(task),
}));

vi.mock('@/lib/copy-queue', () => ({ requestCopy: vi.fn(async () => 'made') }));

const DAY = 24 * 60 * 60 * 1000;
const random = () => randomBytes(16).toString('hex');
const nowInSeconds = () => Math.floor(Date.now() / 1000);

let sessionHash: string;
let paymentId: string;

beforeEach(async () => {
  afterwards.length = 0;
  vi.clearAllMocks();
  sessionHash = random();
  await createOrder({ sessionHash, paper: papers[0]!, currency: 'USD' });
  paymentId = (await order()).providerPaymentId!;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function order() {
  const [found] = await listOrders(sessionHash);
  return found!;
}

type AboutPayment = Extract<PaymentEvent, { type: 'payment.succeeded' | 'payment.failed' }>;

function event(overrides: Partial<AboutPayment> = {}): PaymentEvent {
  return {
    id: `evt_${random()}`,
    type: 'payment.succeeded',
    paymentId,
    amount: 400,
    currency: 'USD',
    ...overrides,
  };
}

// Written out from the documented scheme rather than shared with the code under test.
function signature(body: string, timestamp = nowInSeconds(), secret = process.env.TESTPAY_SECRET!) {
  const v1 = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

function post(body: string, header = signature(body)) {
  const headers = { 'testpay-signature': header };
  return POST(
    new Request('http://shop.test/api/webhooks/testpay', { method: 'POST', headers, body }),
  );
}

async function deliver(sent: PaymentEvent) {
  const response = await post(JSON.stringify(sent));
  expect(response.status).toBe(200);
  return ((await response.json()) as { outcome: string }).outcome;
}

const finishWork = () => Promise.all(afterwards.splice(0).map((task) => task()));

const recorded = (id: string) =>
  db.select().from(webhookEvents).where(eq(webhookEvents.eventId, id));

test('a successful payment marks the order as paid', async () => {
  const sent = event();
  expect(await deliver(sent)).toBe('applied');
  expect(await order()).toMatchObject({ status: 'paid', paidAt: expect.any(Date) });
  expect(await recorded(sent.id)).toMatchObject([{ outcome: 'applied', type: sent.type }]);
});

test('a payment asks for the personal copy once, after the answer', async () => {
  const sent = event();
  await Promise.all([deliver(sent), deliver(sent), deliver(event())]);
  expect(requestCopy).not.toHaveBeenCalled();
  await finishWork();
  expect(requestCopy).toHaveBeenCalledExactlyOnceWith({
    orderId: (await order()).id,
    paper: 'isometric',
  });
});

test('a payment that did not go through asks for no copy', async () => {
  await deliver(event({ type: 'payment.failed' }));
  await deliver(event({ amount: 1 }));
  expect(afterwards).toEqual([]);
});

test('a copy that cannot be made does not hurt the payment, and only its error name is logged', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(requestCopy).mockRejectedValueOnce(new TypeError('secret detail'));
  expect(await deliver(event())).toBe('applied');
  await finishWork();
  expect((await order()).status).toBe('paid');
  expect(log.mock.calls.flat().join(' ')).toMatch(/TypeError$/);
});

test('a repeated delivery changes nothing', async () => {
  const sent = event();
  await deliver(sent);
  const { paidAt } = await order();
  expect(await deliver(sent)).toBe('duplicate');
  expect((await order()).paidAt).toEqual(paidAt);
});

test('simultaneous deliveries of one event apply it once', async () => {
  const sent = event();
  const outcomes = await Promise.all(Array.from({ length: 5 }, () => deliver(sent)));
  expect(outcomes.sort()).toEqual(['applied', ...Array(4).fill('duplicate')]);
  expect(await recorded(sent.id)).toHaveLength(1);
});

test('a success and a failure at the same moment always end in paid', async () => {
  await Promise.all([
    deliver(event({ type: 'payment.failed' })),
    deliver(event()),
    deliver(event({ type: 'payment.failed' })),
  ]);
  expect((await order()).status).toBe('paid');
});

test('a second success under another event id does not move the payment time', async () => {
  await deliver(event());
  const { paidAt } = await order();
  expect(await deliver(event())).toBe('ignored');
  expect((await order()).paidAt).toEqual(paidAt);
});

test('a failure that arrives after the payment is ignored', async () => {
  await deliver(event());
  expect(await deliver(event({ type: 'payment.failed' }))).toBe('ignored');
  expect((await order()).status).toBe('paid');
});

test('a success that arrives after a failure still pays the order', async () => {
  expect(await deliver(event({ type: 'payment.failed' }))).toBe('applied');
  expect(await order()).toMatchObject({ status: 'failed', paidAt: null });
  expect(await deliver(event())).toBe('applied');
  expect((await order()).status).toBe('paid');
});

test.each([
  ['amount', { amount: 1 }],
  ['currency', { currency: 'JPY' as const }],
])('an event with the wrong %s is recorded and rejected', async (_, wrong) => {
  const sent = event(wrong);
  expect(await deliver(sent)).toBe('rejected');
  expect((await order()).status).toBe('pending');
  expect(await recorded(sent.id)).toMatchObject([{ outcome: 'rejected' }]);
});

test('an event for an unknown payment is refused, and works once the order exists', async () => {
  const sent = event({ paymentId: `pay_${random()}` });
  expect((await post(JSON.stringify(sent))).status).toBe(404);
  expect(await recorded(sent.id)).toEqual([]);

  await db
    .update(orders)
    .set({ providerPaymentId: sent.paymentId })
    .where(eq(orders.sessionHash, sessionHash));
  expect(await deliver(sent)).toBe('applied');
});

test('an error halfway leaves no trace, so the next delivery works', async () => {
  const sent = event();
  const transaction = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementationOnce((run, config) =>
    transaction((tx) => {
      // The event is already inserted when the order update fails.
      vi.spyOn(tx, 'update').mockImplementation(() => {
        throw new Error('connection lost');
      });
      return run(tx);
    }, config),
  );
  await expect(post(JSON.stringify(sent))).rejects.toThrow('connection lost');
  expect(await recorded(sent.id)).toEqual([]);
  expect((await order()).status).toBe('pending');

  expect(await deliver(sent)).toBe('applied');
});

test.each<[string, (body: string) => Promise<Response>]>([
  ['a changed body', (body) => post(body.replace('400', '401'), signature(body))],
  ['the wrong secret', (body) => post(body, signature(body, nowInSeconds(), 'guess'))],
  ['a signature from six minutes ago', (body) => post(body, signature(body, nowInSeconds() - 360))],
  ['a signature from the future', (body) => post(body, signature(body, nowInSeconds() + 360))],
  [
    'an old signature with a new timestamp',
    (body) =>
      post(body, signature(body, nowInSeconds() - 360).replace(/t=\d+/, `t=${nowInSeconds()}`)),
  ],
  ['an empty header', (body) => post(body, '')],
  ['a malformed header', (body) => post(body, `t=${nowInSeconds()},v1=abc`)],
  [
    'no header',
    (body) => POST(new Request('http://shop.test/api/webhooks/testpay', { method: 'POST', body })),
  ],
])('%s is refused', async (_, send) => {
  const sent = event();
  expect((await send(JSON.stringify(sent))).status).toBe(400);
  expect((await order()).status).toBe('pending');
  expect(await recorded(sent.id)).toEqual([]);
});

test('a body over 16 KB is refused even when the signature is right', async () => {
  const body = JSON.stringify({ ...event(), padding: 'x'.repeat(16 * 1024) });
  expect((await post(body)).status).toBe(413);
  expect((await order()).status).toBe('pending');
});

test('an event that could not be delivered for three days still applies', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));
  expect(await settleTestSubject(paymentId, 'succeeded')).toMatchObject({ delivered: false });
  expect((await order()).status).toBe('pending');

  const createdAt = new Date(Date.now() - 3 * DAY);
  await db.update(orders).set({ createdAt }).where(eq(orders.sessionHash, sessionHash));
  await db.update(testpayPayments).set({ createdAt }).where(eq(testpayPayments.id, paymentId));

  vi.stubGlobal('fetch', (url: string, init: RequestInit) => POST(new Request(url, init)));
  expect(await settleTestSubject(paymentId, 'succeeded')).toMatchObject({ delivered: true });
  expect((await order()).status).toBe('paid');
});

test('the first outcome of a test payment sticks, and settling again resends the same event', async () => {
  const bodies: unknown[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    expect(url).toBe(`${process.env.APP_URL}/api/webhooks/testpay`);
    bodies.push(init.body);
    return POST(new Request(url, init));
  });
  const { id } = await order();
  const failed = { reference: id, paymentId, delivered: true };
  expect(await settleTestSubject(paymentId, 'failed')).toEqual(failed);
  expect(await settleTestSubject(paymentId, 'succeeded')).toEqual(failed);
  expect((await order()).status).toBe('failed');
  expect(bodies[1]).toBe(bodies[0]);
  expect(await settleTestSubject(`pay_${'x'.repeat(22)}`, 'succeeded')).toBeUndefined();
  // Postgres refuses a null byte with an error, which would be a 500 instead of a 404.
  expect(await settleTestSubject('pay_\0', 'succeeded')).toBeUndefined();
  expect(await getTestPayment('pay_\0')).toBeUndefined();
});

test('opposite answers at the same time send one event', async () => {
  const bodies = new Set<unknown>();
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    bodies.add(init.body);
    return POST(new Request(url, init));
  });
  await Promise.all([
    settleTestSubject(paymentId, 'succeeded'),
    settleTestSubject(paymentId, 'failed'),
  ]);
  expect(bodies.size).toBe(1);
});
