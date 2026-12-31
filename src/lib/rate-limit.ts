import { createHmac } from 'node:crypto';
import { lt, sql } from 'drizzle-orm';
import { db } from './db';
import { rateLimits } from './db/schema';
import { env } from './env';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const limits = {
  buy: { visitorPerHour: 10, shopPerDay: 500 },
  settle: { visitorPerHour: 30, shopPerDay: Infinity },
  refund: { visitorPerHour: 20, shopPerDay: 500 },
  // At least two reads of the bucket each, and a purchase is one more. 2,500 a day are free.
  download: { visitorPerHour: 30, shopPerDay: 900 },
};

export async function takeTokens(headers: Headers, action: keyof typeof limits): Promise<boolean> {
  const ip = headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() || 'local';
  const visitor = createHmac('sha256', env('RATE_LIMIT_SECRET')).update(ip).digest('hex');
  const { visitorPerHour, shopPerDay } = limits[action];
  // The visitor's limit comes first, so one blocked visitor cannot use up the shop's day.
  return (
    (await take(`${action}:${visitor}`, HOUR, visitorPerHour)) &&
    (shopPerDay === Infinity || (await take(`${action}:shop`, DAY, shopPerDay)))
  );
}

async function take(key: string, window: number, limit: number): Promise<boolean> {
  const windowStart = new Date(Math.floor(Date.now() / window) * window);
  // One statement, so parallel requests cannot both take the last token. At the limit it changes no row.
  const taken = await db
    .insert(rateLimits)
    .values({ key, windowStart })
    .onConflictDoUpdate({
      target: [rateLimits.key, rateLimits.windowStart],
      set: { count: sql`${rateLimits.count} + 1` },
      setWhere: lt(rateLimits.count, limit),
    })
    .returning({ count: rateLimits.count });
  return taken.length > 0;
}
