import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { after } from 'next/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { refund, send, settle } from '@/app/actions';
import { POST } from '@/app/api/webhooks/testpay/route';
import { GET } from '@/app/orders/[id]/download/route';
import { papers } from '@/lib/catalog';
import { db } from '@/lib/db';
import {
  orders,
  refunds,
  testpayDeliveries,
  testpayPayments,
  testpayRefunds,
  webhookEvents,
} from '@/lib/db/schema';
import type { Currency } from '@/lib/money';
import {
  applyPaymentEvent,
  createOrder,
  getOrder,
  listOrders,
  listRefunds,
  orderState,
  refundable,
  requestRefund,
  UnknownPaymentError,
  type Order,
  type Refund,
} from '@/lib/orders';
import { RefundRefusedError, type PaymentEvent } from '@/lib/payments/provider';
import {
  getTestPayment,
  listTestDeliveries,
  listTestRefunds,
  settleTestSubject,
  testpay,
  faults,
  type Fault,
} from '@/lib/payments/testpay';
import { takeTokens } from '@/lib/rate-limit';

const browser = vi.hoisted(() => ({ session: '' as string | undefined, headers: new Headers() }));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => browser.session && { value: browser.session } }),
  headers: async () => browser.headers,
}));

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect: ${url}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));

vi.mock('@/lib/storage', () => ({ presignCopy: async () => 'https://files.test/signed' }));

// The real one only works inside a request that Next.js handles.
vi.mock('next/server', () => ({ after: vi.fn() }));

// The real limiter, watched. Running it dry here would eat into the shop's shared daily count.
vi.mock('@/lib/rate-limit', { spy: true });

const online = (url: string, init: RequestInit) =>
  // Next.js turns an error in a route into a 500.
  POST(new Request(url, init)).catch(() => new Response(null, { status: 500 }));
const offline = () => Promise.reject(new TypeError('fetch failed'));

beforeEach(() => {
  browser.session = randomUUID();
  browser.headers = new Headers({ 'x-vercel-forwarded-for': randomUUID() });
  vi.stubGlobal('fetch', online);
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const session = () => createHash('sha256').update(browser.session!).digest('hex');

async function newOrder(outcome?: 'succeeded' | 'failed', currency: Currency = 'USD') {
  await createOrder({ sessionHash: session(), paper: papers[0]!, currency });
  const [order] = await listOrders(session());
  if (outcome) await settleTestSubject(order!.providerPaymentId!, outcome);
  return (await getOrder(order!.id, order!.sessionHash))!;
}

const reload = async (order: Order) => (await getOrder(order.id, order.sessionHash))!;
const state = async (order: Order) => orderState(await reload(order));

const ask = (order: Order, amount: number, key: string = randomUUID()) =>
  requestRefund({ orderId: order.id, sessionHash: order.sessionHash, key, amount });

/** Asks for a refund the provider accepts, and returns it as the shop stored it. */
async function askFor(order: Order, amount: number) {
  const key = randomUUID();
  expect(await ask(order, amount, key)).toBe('requested');
  return (await listRefunds(order.id)).find(({ id }) => id === key)!;
}

const statuses = async (order: Order) => (await listRefunds(order.id)).map(({ status }) => status);

/** Whatever happened before, the totals on the order have to match its refunds. */
async function expectTotals(order: Order, expected: { pending: number; refunded: number }) {
  const rows = await listRefunds(order.id);
  const sum = (status: string) =>
    rows.filter((row) => row.status === status).reduce((total, row) => total + row.amount, 0);
  expect({ pending: sum('pending'), refunded: sum('succeeded') }).toEqual(expected);
  expect(await reload(order)).toMatchObject({
    refundPendingAmount: expected.pending,
    refundedAmount: expected.refunded,
  });
}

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
  return error?.message.replace('redirect: ', '') ?? 'nowhere';
}

const sendFault = (subject: string, fault: Fault) => run(send(form({ subject, fault })));

const download = async (order: Order) => {
  const url = `http://shop.test/orders/${order.id}/download`;
  const response = await GET(new Request(url, { headers: browser.headers }), {
    params: Promise.resolve({ id: order.id }),
  });
  return response.headers.get('location');
};
const FILE = 'https://files.test/signed';

test('a full refund closes the download as soon as it is asked for', async () => {
  const order = await newOrder('succeeded');
  expect(refundable(order)).toBe(400);
  expect(await download(order)).toBe(FILE);

  const { providerRefundId } = await askFor(order, 400);
  expect(await state(order)).toBe('refunding');
  expect(refundable(await reload(order))).toBe(0);
  expect(await download(order)).toBe(`/orders/${order.id}`);

  const approve = settle(form({ subject: providerRefundId!, outcome: 'succeeded' }));
  expect(await run(approve)).toBe(`/orders/${order.id}`);
  expect(await state(order)).toBe('refunded');
  await expectTotals(order, { pending: 0, refunded: 400 });
  expect(await download(order)).toBe(`/orders/${order.id}`);
});

test('a declined refund opens the download again', async () => {
  const order = await newOrder('succeeded');
  const { providerRefundId } = await askFor(order, 400);
  await settleTestSubject(providerRefundId!, 'failed');
  expect(await state(order)).toBe('paid');
  expect(await statuses(order)).toEqual(['failed']);
  await expectTotals(order, { pending: 0, refunded: 0 });
  expect(await download(order)).toBe(FILE);
});

test('an order can be refunded in parts until nothing is left', async () => {
  const order = await newOrder('succeeded');
  const first = await askFor(order, 150);
  expect(await state(order)).toBe('paid');
  await settleTestSubject(first.providerRefundId!, 'succeeded');
  expect(await state(order)).toBe('partly-refunded');
  expect(await download(order)).toBe(FILE);

  expect(await ask(order, 251)).toBe('invalid');
  const second = await askFor(order, 250);
  expect(await state(order)).toBe('refunding');
  await settleTestSubject(second.providerRefundId!, 'succeeded');
  expect(await state(order)).toBe('refunded');
  expect(await ask(order, 1)).toBe('invalid');
  // The payment asked for the personal copy. The refunds ask for nothing.
  expect(after).toHaveBeenCalledTimes(1);
  await expectTotals(order, { pending: 0, refunded: 400 });
  expect((await listRefunds(order.id)).map(({ id }) => id)).toEqual([first.id, second.id]);
});

test('the refund form takes an amount as people write it', async () => {
  const order = await newOrder('succeeded');
  const submit = (fields: Record<string, string>) =>
    run(refund(form({ order: order.id, request: randomUUID(), amount: '1.50', ...fields })));
  expect(await submit({})).toBe(order.checkoutUrl);
  expect(await listTestRefunds(order.providerPaymentId!)).toMatchObject([
    { amount: 150, status: 'open' },
  ]);

  vi.clearAllMocks();
  for (const amount of ['2.51', '0', '-1', '1.005', '1e2', '', '99999999999']) {
    expect(await submit({ amount })).toBe(`/orders/${order.id}?refund=invalid`);
  }
  // A typing mistake does not use up the visitor's limit.
  expect(takeTokens).not.toHaveBeenCalled();
  expect(await submit({ request: 'not-a-uuid' })).toBe('not found');
  expect(await submit({ order: 'not-a-uuid' })).toBe('not found');
  expect(await run(refund(form({ order: order.id, request: randomUUID() })))).toBe('not found');
  await expectTotals(order, { pending: 150, refunded: 0 });
});

test('yen are refunded whole', async () => {
  const order = await newOrder('succeeded', 'JPY');
  const submit = (amount: string) =>
    run(refund(form({ order: order.id, request: randomUUID(), amount })));
  expect(await submit('1.5')).toBe(`/orders/${order.id}?refund=invalid`);
  expect(await submit('601')).toBe(`/orders/${order.id}?refund=invalid`);
  expect(await submit('600')).toBe(order.checkoutUrl);
  const [asked] = await listTestRefunds(order.providerPaymentId!);
  await settleTestSubject(asked!.id, 'succeeded');
  expect(await reload(order)).toMatchObject({ amount: 600, refundedAmount: 600 });
});

test.each([undefined, 'failed'] as const)(
  'an order that is not paid has nothing to refund (%s)',
  async (outcome) => {
    const order = await newOrder(outcome);
    expect(refundable(order)).toBe(0);
    expect(await ask(order, 100)).toBe('invalid');
    const submit = refund(form({ order: order.id, request: randomUUID(), amount: '1' }));
    expect(await run(submit)).toBe(`/orders/${order.id}?refund=invalid`);
    expect(await listRefunds(order.id)).toEqual([]);
  },
);

test('nobody can refund an order from another session', async () => {
  const order = await newOrder('succeeded');
  const everything = async () => [
    await reload(order),
    await listRefunds(order.id),
    await listTestRefunds(order.providerPaymentId!),
  ];
  const before = await everything();
  const submit = () => run(refund(form({ order: order.id, request: randomUUID(), amount: '1' })));

  vi.clearAllMocks();
  browser.session = randomUUID();
  expect(await submit()).toBe('not found');
  browser.session = undefined;
  expect(await submit()).toBe('not found');
  const stranger = { orderId: order.id, sessionHash: randomUUID(), key: randomUUID(), amount: 100 };
  expect(await requestRefund(stranger)).toBeUndefined();
  expect(await everything()).toEqual(before);
  expect(takeTokens).not.toHaveBeenCalled();
});

test('a form sent twice asks for one refund, even when it is for everything', async () => {
  const order = await newOrder('succeeded');
  const fields = form({ order: order.id, request: randomUUID(), amount: '4.00' });
  expect(await run(refund(fields))).toBe(order.checkoutUrl);
  expect(await run(refund(fields))).toBe(order.checkoutUrl);
  expect(await listTestRefunds(order.providerPaymentId!)).toHaveLength(1);
  await expectTotals(order, { pending: 400, refunded: 0 });
});

test('a form sent several times at once asks for one refund', async () => {
  const order = await newOrder('succeeded');
  const key = randomUUID();
  const results = await Promise.all(Array.from({ length: 5 }, () => ask(order, 150, key)));
  expect(results).toEqual(Array(5).fill('requested'));
  expect(await listTestRefunds(order.providerPaymentId!)).toMatchObject([{ key, amount: 150 }]);
  await expectTotals(order, { pending: 150, refunded: 0 });
});

test('requests at the same moment never promise more than the price', async () => {
  const order = await newOrder('succeeded');
  const results = await Promise.all(Array.from({ length: 5 }, () => ask(order, 150)));
  expect(results.sort()).toEqual(['invalid', 'invalid', 'invalid', 'requested', 'requested']);
  expect(await listTestRefunds(order.providerPaymentId!)).toHaveLength(2);
  await expectTotals(order, { pending: 300, refunded: 0 });
});

test('a key belongs to one amount of one order', async () => {
  const [order, other] = [await newOrder('succeeded'), await newOrder('succeeded')];
  const key = randomUUID();
  expect(await ask(order, 100, key)).toBe('requested');
  expect(await ask(order, 200, key)).toBe('stale');
  expect(await ask(other, 100, key)).toBe('stale');
  await expectTotals(order, { pending: 100, refunded: 0 });
  await expectTotals(other, { pending: 0, refunded: 0 });

  const shared = randomUUID();
  const results = await Promise.all([ask(order, 100, shared), ask(other, 100, shared)]);
  expect(results.sort()).toEqual(['requested', 'stale']);
});

test.each(['before', 'after'] as const)(
  'a connection lost %s the provider heard the request can be picked up again',
  async (moment) => {
    const order = await newOrder('succeeded');
    const key = randomUUID();
    const createRefund = testpay.createRefund;
    vi.spyOn(testpay, 'createRefund').mockImplementationOnce(async (input) => {
      if (moment === 'after') await createRefund(input);
      throw new Error('connection lost');
    });
    await expect(ask(order, 400, key)).rejects.toThrow('connection lost');
    expect(await listRefunds(order.id)).toMatchObject([
      { id: key, status: 'pending', providerRefundId: null },
    ]);
    expect(await state(order)).toBe('refunding');

    // An answer that comes before the shop knows the refund is refused, so it can be sent again.
    const [early] = await listTestRefunds(order.providerPaymentId!);
    if (early) {
      expect(await settleTestSubject(early.id, 'succeeded')).toMatchObject({ delivered: false });
    }

    const again = form({ order: order.id, request: key, amount: '4' });
    expect(await run(refund(again))).toBe(order.checkoutUrl);
    const asked = await listTestRefunds(order.providerPaymentId!);
    expect(asked).toHaveLength(1);
    await settleTestSubject(asked[0]!.id, 'succeeded');
    expect(await state(order)).toBe('refunded');
    await expectTotals(order, { pending: 0, refunded: 400 });
  },
);

test('a refund the provider refuses gives the money back to the order once', async () => {
  const order = await newOrder('succeeded');
  await askFor(order, 100);
  const refuse = vi
    .spyOn(testpay, 'createRefund')
    .mockRejectedValue(new RefundRefusedError('no money'));
  const key = randomUUID();
  const results = await Promise.all(Array.from({ length: 5 }, () => ask(order, 300, key)));
  expect(results).toEqual(Array(5).fill('refused'));
  expect(await statuses(order)).toEqual(['pending', 'failed']);
  await expectTotals(order, { pending: 100, refunded: 0 });

  // Nothing is set aside for it any more, so it stays closed even if the provider would now accept.
  refuse.mockRestore();
  expect(await ask(order, 300, key)).toBe('refused');
  expect(await listTestRefunds(order.providerPaymentId!)).toHaveLength(1);

  const submit = refund(form({ order: order.id, request: key, amount: '3' }));
  expect(await run(submit)).toBe(`/orders/${order.id}?refund=refused`);
});

test('the provider counts for itself', async () => {
  const [order, unpaid] = [await newOrder('succeeded'), await newOrder()];
  const create = (amount: number, key: string = randomUUID(), of = order) =>
    testpay.createRefund({ key, paymentId: of.providerPaymentId!, amount });
  await expect(create(401)).rejects.toThrow(RefundRefusedError);
  await expect(create(-100)).rejects.toMatchObject({
    cause: { constraint_name: 'testpay_refunds_amount_positive' },
  });
  await expect(create(100, randomUUID(), unpaid)).rejects.toThrow(RefundRefusedError);

  const results = await Promise.allSettled(Array.from({ length: 5 }, () => create(150)));
  expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(2);

  const key = randomUUID();
  const same = await Promise.all(Array.from({ length: 5 }, () => create(100, key)));
  expect(new Set(same.map(({ refundId }) => refundId)).size).toBe(1);
  expect(same[0]!.refundId).toMatch(/^ref_[\w-]{22}$/);

  // Declined money can be asked for again.
  await expect(create(100)).rejects.toThrow(RefundRefusedError);
  await settleTestSubject(same[0]!.refundId, 'failed');
  await create(100);
});

const event = (
  order: Order,
  { providerRefundId, amount }: Refund,
  overrides: Partial<Extract<PaymentEvent, { refundId: string }>> = {},
): PaymentEvent => ({
  id: `evt_${randomUUID()}`,
  type: 'refund.succeeded',
  paymentId: order.providerPaymentId!,
  refundId: providerRefundId!,
  amount,
  currency: order.currency,
  ...overrides,
});
const apply = (sent: PaymentEvent) => applyPaymentEvent('testpay', sent);
const recorded = (id: string) => db.$count(webhookEvents, eq(webhookEvents.eventId, id));

test('one refund event counts once, however often and however fast it arrives', async () => {
  const order = await newOrder('succeeded');
  const sent = event(order, await askFor(order, 150));
  const outcomes = await Promise.all(Array.from({ length: 5 }, () => apply(sent)));
  expect(outcomes.sort()).toEqual(['applied', ...Array(4).fill('duplicate')]);
  expect(await apply(sent)).toBe('duplicate');
  expect(await apply({ ...sent, id: randomUUID() })).toBe('ignored');
  await expectTotals(order, { pending: 0, refunded: 150 });
});

test('answers to different refunds of one order at the same moment all count', async () => {
  const order = await newOrder('succeeded');
  const asked = [await askFor(order, 100), await askFor(order, 120), await askFor(order, 90)];
  await Promise.all([
    apply(event(order, asked[0]!)),
    apply(event(order, asked[1]!)),
    apply(event(order, asked[2]!, { type: 'refund.failed' })),
    ask(order, 50),
  ]);
  await expectTotals(order, { pending: 50, refunded: 220 });
});

test.each([
  [
    ['refund.succeeded', 'refund.failed'],
    ['applied', 'ignored'],
  ],
  [
    ['refund.failed', 'refund.succeeded'],
    ['applied', 'applied'],
  ],
] as const)('%j ends in a refund', async (types, outcomes) => {
  const order = await newOrder('succeeded');
  const asked = await askFor(order, 400);
  for (const [i, type] of types.entries()) {
    expect(await apply(event(order, asked, { type }))).toBe(outcomes[i]);
  }
  expect(await statuses(order)).toEqual(['succeeded']);
  await expectTotals(order, { pending: 0, refunded: 400 });
});

test('a success and a failure at the same moment always end in a refund', async () => {
  const order = await newOrder('succeeded');
  const asked = await askFor(order, 400);
  await Promise.all([
    apply(event(order, asked, { type: 'refund.failed' })),
    apply(event(order, asked)),
    apply(event(order, asked, { type: 'refund.failed' })),
  ]);
  await expectTotals(order, { pending: 0, refunded: 400 });
});

test.each([
  ['amount', { amount: 400 }],
  ['currency', { currency: 'EUR' as const }],
])('a refund event with the wrong %s is rejected', async (_, wrong) => {
  const order = await newOrder('succeeded');
  const asked = await askFor(order, 150);
  expect(await apply(event(order, asked, wrong))).toBe('rejected');
  await expectTotals(order, { pending: 150, refunded: 0 });
});

test('a refund only counts for the payment it belongs to', async () => {
  const [order, other] = [await newOrder('succeeded'), await newOrder('succeeded')];
  const asked = await askFor(order, 150);
  const sent = event(other, asked);
  await expect(apply(sent)).rejects.toThrow(UnknownPaymentError);
  expect(await recorded(sent.id)).toBe(0);
  await expectTotals(order, { pending: 150, refunded: 0 });
  await expectTotals(other, { pending: 0, refunded: 0 });
});

test('a lost approval still counts after a late failure and a second request', async () => {
  const order = await newOrder('succeeded');
  const { providerRefundId } = await askFor(order, 400);
  const lost = form({ subject: providerRefundId!, outcome: 'succeeded', lose: 'on' });
  expect(await run(settle(lost))).toBe(`/orders/${order.id}`);
  expect(await state(order)).toBe('refunding');

  await sendFault(providerRefundId!, 'contradiction');
  expect(await state(order)).toBe('paid');
  // The shop believes the money is still there. The provider knows better.
  expect(await ask(order, 400)).toBe('refused');

  await sendFault(providerRefundId!, 'again');
  expect(await state(order)).toBe('refunded');
  await expectTotals(order, { pending: 0, refunded: 400 });
});

test('a late success that does not fit leaves no trace, and works once there is room', async () => {
  const order = await newOrder('succeeded');
  const first = await askFor(order, 400);
  await settleTestSubject(first.providerRefundId!, 'succeeded', true);
  await sendFault(first.providerRefundId!, 'contradiction');

  // A second request sets the money aside, but never reaches the provider.
  vi.spyOn(testpay, 'createRefund').mockRejectedValueOnce(new Error('connection lost'));
  const key = randomUUID();
  await expect(ask(order, 400, key)).rejects.toThrow('connection lost');

  const again = form({ subject: first.providerRefundId!, outcome: 'succeeded' });
  expect(await run(settle(again))).toBe(`${order.checkoutUrl}?undelivered=1`);
  expect(await listTestDeliveries(order.providerPaymentId!)).toMatchObject([
    { answer: 500, outcome: null },
    {},
    {},
    {},
  ]);
  expect(await recorded(`evt_${first.providerRefundId}`)).toBe(0);
  expect(await statuses(order)).toEqual(['failed', 'pending']);
  await expectTotals(order, { pending: 400, refunded: 0 });

  expect(await ask(order, 400, key)).toBe('refused');
  expect(await run(settle(again))).toBe(`/orders/${order.id}`);
  await expectTotals(order, { pending: 0, refunded: 400 });
});

test('the database itself refuses to give back more than the price', async () => {
  const order = await newOrder('succeeded');
  for (const change of [
    { refundedAmount: 401 },
    { refundPendingAmount: 401 },
    { refundPendingAmount: 200, refundedAmount: 201 },
    { refundPendingAmount: -1 },
  ]) {
    await expect(
      db.update(orders).set(change).where(eq(orders.id, order.id)),
    ).rejects.toMatchObject({ cause: { constraint_name: 'orders_refunds_fit' } });
  }
});

const applied = { answer: 200, outcome: 'applied' };
const duplicate = { answer: 200, outcome: 'duplicate' };

test.each<[Fault, object[]]>([
  ['again', [{ ...duplicate, amount: 400 }]],
  ['burst', [duplicate, duplicate, duplicate]],
  ['contradiction', [{ answer: 200, outcome: 'ignored' }]],
  ['wrong-amount', [{ answer: 200, outcome: 'rejected', amount: 401 }]],
  ['forged', [{ answer: 400, outcome: null }]],
])('%s about a payment or a refund changes nothing', async (fault, answers) => {
  const order = await newOrder('succeeded');
  const page = order.checkoutUrl!;
  expect(await sendFault(order.providerPaymentId!, fault)).toBe(page);
  expect(await listTestDeliveries(order.providerPaymentId!)).toMatchObject([...answers, applied]);
  expect(await reload(order)).toEqual(order);

  const { providerRefundId } = await askFor(order, 400);
  await settleTestSubject(providerRefundId!, 'succeeded');
  const refunded = await reload(order);
  expect(await sendFault(providerRefundId!, fault)).toBe(page);
  const sent = await listTestDeliveries(order.providerPaymentId!);
  expect(sent.slice(0, answers.length + 1)).toMatchObject([...answers, applied]);
  expect(sent[0]!.type).toBe(fault === 'contradiction' ? 'refund.failed' : 'refund.succeeded');
  expect(await reload(order)).toEqual(refunded);
});

test('a burst that brings the news for the first time applies it once', async () => {
  const order = await newOrder();
  const id = order.providerPaymentId!;
  await settleTestSubject(id, 'succeeded', true);
  await sendFault(id, 'burst');
  const outcomes = (await listTestDeliveries(id)).map(({ outcome }) => outcome);
  expect(outcomes.sort()).toEqual(['applied', 'duplicate', 'duplicate', null]);
  expect(await state(order)).toBe('paid');
});

test('faults are only for finished payments and refunds', async () => {
  const order = await newOrder();
  const id = order.providerPaymentId!;
  for (const fault of faults) {
    expect(await sendFault(id, fault)).toBe('not found');
    expect(await sendFault(`ref_${'x'.repeat(22)}`, fault)).toBe('not found');
  }
  expect(await sendFault('ref_\0', 'again')).toBe('not found');
  await settleTestSubject(id, 'failed');
  // Calling a declined payment approved would give the paper away.
  expect(await sendFault(id, 'contradiction')).toBe('not found');
  expect(await sendFault(id, 'explode' as Fault)).toBe('not found');
  expect(await listTestDeliveries(id)).toHaveLength(1);
});

test('a lost message is on record, and sending it again completes the order', async () => {
  const order = await newOrder();
  const subject = order.providerPaymentId!;
  const lost = form({ subject, outcome: 'succeeded', lose: 'on' });
  expect(await run(settle(lost))).toBe(`/orders/${order.id}`);
  expect((await getTestPayment(subject))?.status).toBe('succeeded');
  expect(await state(order)).toBe('pending');

  await sendFault(subject, 'again');
  expect(await state(order)).toBe('paid');
  expect(await listTestDeliveries(subject)).toMatchObject([
    applied,
    { type: 'payment.succeeded', amount: 400, answer: null, outcome: null },
  ]);
});

test('a shop that cannot be reached is on record without an answer', async () => {
  const order = await newOrder('succeeded');
  const { providerRefundId: subject } = await askFor(order, 100);
  vi.stubGlobal('fetch', offline);
  expect(await run(settle(form({ subject: subject!, outcome: 'failed' })))).toBe(
    `${order.checkoutUrl}?undelivered=1`,
  );
  const [last] = await listTestDeliveries(order.providerPaymentId!);
  expect(last).toMatchObject({ type: 'refund.failed', amount: 100, answer: null, outcome: null });
});

test('a visitor over the limit goes to the limit page and nothing is refunded', async () => {
  const order = await newOrder('succeeded');
  vi.mocked(takeTokens).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
  const submit = refund(form({ order: order.id, request: randomUUID(), amount: '1' }));
  expect(await run(submit)).toBe('/limit');
  expect(await listRefunds(order.id)).toEqual([]);
  expect(await sendFault(order.providerPaymentId!, 'again')).toBe('/limit');
  expect(vi.mocked(takeTokens).mock.calls.map(([, action]) => action)).toEqual([
    'refund',
    'settle',
  ]);
});

test('refunds and messages are deleted with their order after 30 days', async () => {
  const order = await newOrder('succeeded');
  const paymentId = order.providerPaymentId!;
  await askFor(order, 100);
  const left = () =>
    Promise.all([
      db.$count(refunds, eq(refunds.orderId, order.id)),
      db.$count(testpayRefunds, eq(testpayRefunds.paymentId, paymentId)),
      db.$count(testpayDeliveries, eq(testpayDeliveries.paymentId, paymentId)),
    ]);
  expect(await left()).toEqual([1, 1, 1]);

  const createdAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  await db.update(orders).set({ createdAt }).where(eq(orders.id, order.id));
  await db.update(testpayPayments).set({ createdAt }).where(eq(testpayPayments.id, paymentId));
  await newOrder();
  expect(await left()).toEqual([0, 0, 0]);
});
