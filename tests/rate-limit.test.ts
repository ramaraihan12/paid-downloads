import { randomInt, randomUUID } from 'node:crypto';
import { and, eq, gte, lt } from 'drizzle-orm';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { db } from '@/lib/db';
import { rateLimits } from '@/lib/db/schema';
import { takeTokens } from '@/lib/rate-limit';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// The shop's daily count is shared by everyone, so each test gets a day of its own, far ahead.
let day: number;

beforeEach(() => {
  day = randomInt(30_000, 100_000) * DAY;
  vi.useFakeTimers({ toFake: ['Date'], now: day });
});

afterEach(async () => {
  vi.useRealTimers();
  await db.delete(rateLimits).where(today());
});

const today = () =>
  and(
    gte(rateLimits.windowStart, new Date(day)),
    lt(rateLimits.windowStart, new Date(day + 2 * DAY)),
  );

const from = (ip: string) => new Headers({ 'x-vercel-forwarded-for': ip });

const shopTokens = async (action: string) => {
  const rows = await db
    .select()
    .from(rateLimits)
    .where(and(today(), eq(rateLimits.key, `${action}:shop`)));
  return rows[0]?.count;
};

test.each([
  ['buy', 10],
  ['refund', 20],
] as const)('a visitor out of %s tokens costs the shop nothing', async (action, limit) => {
  const blocked = from(randomUUID());
  // In parallel, to show that no two requests share a token.
  const taken = await Promise.all(Array.from({ length: 25 }, () => takeTokens(blocked, action)));
  expect(taken.filter(Boolean)).toHaveLength(limit);
  expect(await shopTokens(action)).toBe(limit);

  expect(await takeTokens(from(randomUUID()), action)).toBe(true);
  expect(await shopTokens(action)).toBe(limit + 1);
});

test('the visitor limit starts over after an hour, and actions are counted apart', async () => {
  const visitor = from(randomUUID());
  for (let i = 0; i < 10; i++) await takeTokens(visitor, 'buy');
  expect(await takeTokens(visitor, 'buy')).toBe(false);
  expect(await takeTokens(visitor, 'settle')).toBe(true);

  vi.setSystemTime(day + HOUR);
  expect(await takeTokens(visitor, 'buy')).toBe(true);
});

test.each([
  ['buy', 500],
  ['refund', 500],
  ['download', 1200],
] as const)('the whole shop stops at its daily limit for %s', async (action, limit) => {
  await takeTokens(from(randomUUID()), action);
  await db
    .update(rateLimits)
    .set({ count: limit - 1 })
    .where(and(today(), eq(rateLimits.key, `${action}:shop`)));
  expect(await takeTokens(from(randomUUID()), action)).toBe(true);
  expect(await takeTokens(from(randomUUID()), action)).toBe(false);

  vi.setSystemTime(day + DAY);
  expect(await takeTokens(from(randomUUID()), action)).toBe(true);
});

test('only the first forwarded address counts, and it is never stored', async () => {
  const ip = randomUUID();
  await takeTokens(from(ip), 'settle');
  await takeTokens(from(`${ip}, 10.0.0.1`), 'settle');
  const rows = await db.select().from(rateLimits).where(today());
  expect(rows).toMatchObject([{ count: 2 }]);
  expect(rows[0]!.key).not.toContain(ip);
});
