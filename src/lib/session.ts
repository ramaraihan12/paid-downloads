import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { env } from './env';

export const SESSION_DAYS = 30;

const COOKIE = 'session';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** The hash that orders are stored under, never the cookie itself. */
export async function readSession(): Promise<string | undefined> {
  const token = (await cookies()).get(COOKIE)?.value;
  return token ? hash(token) : undefined;
}

/** Call from a server action: pages cannot set cookies. */
export async function startSession(): Promise<string> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value || randomBytes(32).toString('base64url');
  // Set again on every purchase, so the newest order stays reachable for the full 30 days.
  jar.set(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
    secure: env('APP_URL').startsWith('https:'),
  });
  return hash(token);
}
