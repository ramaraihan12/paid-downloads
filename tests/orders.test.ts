import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buy, settle } from '@/app/actions';
import { POST } from '@/app/api/webhooks/testpay/route';
import { papers } from '@/lib/catalog';
import { db } from '@/lib/db';
import { orders, rateLimits, testpayPayments, webhookEvents } from '@/lib/db/schema';
import { createOrder, getOrder, listOrders } from '@/lib/orders';
import { getTestPayment } from '@/lib/payments/testpay';
import { takeTokens } from '@/lib/rate-limit';
import { readSession } from '@/lib/session';

const DAY = 24 * 60 * 60 * 1000;

const request = vi.hoisted(() => ({
  cookies: new Map<string, { value: string; options: object }>(),
  headers: new Headers(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => request.cookies.get(name),
    set: (name: string, value: string, options: object) =>
      request.cookies.set(name, { value, options }),
  }),
  headers: async () => request.headers,
}));

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect: ${url}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));

// The real one only works inside a request that Next.js handles.
vi.mock('next/server', () => ({ after: () => {} }));

beforeEach(() => {
  request.cookies.clear();
  request.headers = new Headers({ 'x-vercel-forwarded-for': randomUUID() });
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => POST(new Request(url, init)));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

/** Runs a server action and returns where it sends the visitor. */
async function run(action: Promise<void>): Promise<string> {
  const error = await action.then(
    () => undefined,
    (thrown: Error) => thrown,
  );
  return error?.message ?? 'nowhere';
}

const newOrder = async (sessionHash: string) => {
  await createOrder({ sessionHash, paper: papers[0]!, currency: 'USD' });
  return (await listOrders(sessionHash))[0]!;
};

test('buying and paying leads to a paid order at the catalogue price', async () => {
  const checkout = await run(buy(form({ paper: 'log-log', currency: 'JPY', amount: '1' })));
  const paymentId = checkout.replace('redirect: /testpay/', '');
  expect(await getTestPayment(paymentId)).toMatchObject({ amount: 750, currency: 'JPY' });

  const [order] = await listOrders((await readSession())!);
  expect(order).toMatchObject({ paperSlug: 'log-log', amount: 750, status: 'pending' });

  const paid = await run(settle(form({ subject: paymentId, outcome: 'succeeded' })));
  expect(paid).toBe(`redirect: /orders/${order!.id}`);
  expect((await getOrder(order!.id, order!.sessionHash))?.status).toBe('paid');
});

test('the session cookie is out of reach of scripts and only its hash is stored', async () => {
  await run(buy(form({ paper: 'staff', currency: 'EUR' })));
  const { value, options } = request.cookies.get('session')!;
  expect(options).toEqual({
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
    secure: false,
  });
  expect(Buffer.from(value, 'base64url')).toHaveLength(32);
  expect(await readSession()).toBe(createHash('sha256').update(value).digest('hex'));

  vi.stubEnv('APP_URL', 'https://shop.test');
  await run(buy(form({ paper: 'staff', currency: 'EUR' })));
  expect(request.cookies.get('session')).toMatchObject({ value, options: { secure: true } });
  expect(await listOrders((await readSession())!)).toHaveLength(2);
});

test('unknown papers, currencies, payments and outcomes are not found', async () => {
  expect(await run(buy(form({ paper: 'gold', currency: 'USD' })))).toBe('not found');
  expect(await run(buy(form({ paper: 'staff', currency: 'GBP' })))).toBe('not found');
  expect(await run(buy(form({})))).toBe('not found');
  expect(request.cookies.size).toBe(0);

  const { providerPaymentId } = await newOrder(randomUUID());
  const payment = providerPaymentId!;
  expect(await run(settle(form({ subject: payment, outcome: 'open' })))).toBe('not found');
  expect((await getTestPayment(payment))?.status).toBe('open');
  const unknown = form({ subject: 'pay_unknown', outcome: 'succeeded' });
  expect(await run(settle(unknown))).toBe('not found');
});

test('a webhook that does not arrive sends the visitor back to the payment', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 500 }));
  const { providerPaymentId: payment } = await newOrder(randomUUID());
  expect(await run(settle(form({ subject: payment!, outcome: 'succeeded' })))).toBe(
    `redirect: /testpay/${payment}?undelivered=1`,
  );
});

test('a visitor over the limit goes to the limit page and nothing is settled', async () => {
  const { providerPaymentId: payment } = await newOrder(randomUUID());
  for (let i = 0; i < 30; i++) await takeTokens(request.headers, 'settle');
  expect(await run(settle(form({ subject: payment!, outcome: 'succeeded' })))).toBe(
    'redirect: /limit',
  );
  expect((await getTestPayment(payment!))?.status).toBe('open');
});

test('two sessions cannot see each other’s orders', async () => {
  const [mine, theirs] = [randomUUID(), randomUUID()];
  const order = await newOrder(mine);
  await newOrder(theirs);
  expect(await getOrder(order.id, mine)).toEqual(order);
  expect(await getOrder(order.id, theirs)).toBeUndefined();
  expect((await listOrders(theirs)).map(({ id }) => id)).not.toContain(order.id);
  expect(await getOrder('not-a-uuid', mine)).toBeUndefined();
});

test('the list starts with the newest order and stops at 50', async () => {
  const sessionHash = randomUUID();
  const order = await newOrder(sessionHash);
  const older = Array.from({ length: 50 }, (_, i) => ({
    ...order,
    id: randomUUID(),
    providerPaymentId: null,
    createdAt: new Date(order.createdAt.getTime() - (i + 1) * 1000),
  }));
  await db.insert(orders).values(older);
  const listed = await listOrders(sessionHash);
  expect(listed.map(({ id }) => id)).toEqual([order, ...older.slice(0, 49)].map(({ id }) => id));
});

test('a purchase deletes everything older than 30 days and nothing newer', async () => {
  const [old, recent] = [randomUUID(), randomUUID()];
  for (const [key, age] of [
    [old, 31],
    [recent, 29],
  ] as const) {
    const at = new Date(Date.now() - age * DAY);
    const { id, providerPaymentId } = await newOrder(key);
    await db.update(orders).set({ createdAt: at }).where(eq(orders.id, id));
    await db
      .update(testpayPayments)
      .set({ createdAt: at, description: key })
      .where(eq(testpayPayments.id, providerPaymentId!));
    await db
      .insert(webhookEvents)
      .values({ provider: 'test', eventId: key, type: 'x', outcome: 'ignored', receivedAt: at });
    await db.insert(rateLimits).values({ key, windowStart: at });
  }

  await newOrder(randomUUID());

  const rowsLeft = (key: string) =>
    Promise.all([
      db.$count(orders, eq(orders.sessionHash, key)),
      db.$count(testpayPayments, eq(testpayPayments.description, key)),
      db.$count(webhookEvents, eq(webhookEvents.eventId, key)),
      db.$count(rateLimits, eq(rateLimits.key, key)),
    ]);
  expect(await rowsLeft(old)).toEqual([0, 0, 0, 0]);
  expect(await rowsLeft(recent)).toEqual([1, 1, 1, 1]);
});
