import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { env } from '@/lib/env';
import { copyKey, objectKey, presignCopy, s3Client, writeCopy } from '@/lib/storage';

// Runs against whatever S3_ENDPOINT points at, after `pnpm files:publish`. Forbidden calls use
// object names the shop never reads, so nothing is lost if a policy turns out to be too loose.
const Bucket = env('S3_BUCKET');
const endpoint = env('S3_ENDPOINT');
const local = new URL(endpoint).hostname === 'localhost';
const outside = 'private/policy-test.txt';
const unused = 'products/policy-test.txt';
const orderId = '3f6c2b1e-90d4-4a57-8c2b-1e7d5a9f0c01';
const otherId = '3f6c2b1e-90d4-4a57-8c2b-1e7d5a9f0c02';

const app = s3Client();
const copies = s3Client('COPIES_');
const publisher = s3Client('PUBLISH_');
const link = async () => (await presignCopy(orderId))!;
const forbidden = { $metadata: { httpStatusCode: 403 } };

// versitygw answers 403 to every bad link. Backblaze B2 answers 401 to unsigned and expired ones.
async function expectDenied(url: string | URL, reason: RegExp) {
  const response = await fetch(url);
  expect([401, 403]).toContain(response.status);
  expect(await response.text()).toMatch(reason);
}

beforeAll(async () => {
  for (const id of [orderId, otherId]) await writeCopy(id, 'isometric', Buffer.from('%PDF-'));
});

// Without a real object there, a 403 could just mean "missing".
describe.runIf(local)('with an object outside products/ and copies/', () => {
  const root = new S3Client({
    endpoint,
    region: env('S3_REGION'),
    forcePathStyle: true,
    credentials: { accessKeyId: 'localroot', secretAccessKey: 'local-root-secret' },
  });
  beforeAll(() => root.send(new PutObjectCommand({ Bucket, Key: outside, Body: 'secret' })));
  afterAll(() => root.send(new DeleteObjectCommand({ Bucket, Key: outside })));

  it.each([
    ['app', app],
    ['copies', copies],
    ['publisher', publisher],
  ])('the %s key cannot read it', async (_name, client) => {
    await expect(client.send(new GetObjectCommand({ Bucket, Key: outside }))).rejects.toMatchObject(
      forbidden,
    );
  });
});

describe('the app key', () => {
  it('reads products/', async () => {
    const object = await app.send(new GetObjectCommand({ Bucket, Key: objectKey('isometric') }));
    expect(object.ContentType).toBe('application/pdf');
    expect(await object.Body?.transformToString()).toMatch(/^%PDF-/);
  });

  it('cannot read outside products/', async () => {
    const read = app.send(new GetObjectCommand({ Bucket, Key: outside }));
    await expect(read).rejects.toMatchObject(forbidden);
  });

  it('cannot read the personal copies', async () => {
    const read = app.send(new GetObjectCommand({ Bucket, Key: copyKey(orderId) }));
    await expect(read).rejects.toMatchObject(forbidden);
  });

  it('cannot write', async () => {
    const write = app.send(new PutObjectCommand({ Bucket, Key: unused, Body: 'x' }));
    await expect(write).rejects.toMatchObject(forbidden);
  });

  it('cannot delete', async () => {
    const remove = app.send(new DeleteObjectCommand({ Bucket, Key: unused }));
    await expect(remove).rejects.toMatchObject(forbidden);
  });

  // Not every provider can hand out a key that reads without listing, so this is a local promise.
  it.runIf(local)('cannot list', async () => {
    const list = app.send(new ListObjectsV2Command({ Bucket, Prefix: 'products/' }));
    await expect(list).rejects.toMatchObject(forbidden);
  });
});

describe('the copies key', () => {
  it.each([objectKey('isometric'), outside])('cannot read %s', async (Key) => {
    const read = copies.send(new GetObjectCommand({ Bucket, Key }));
    await expect(read).rejects.toMatchObject(forbidden);
  });

  it.each([unused, outside])('cannot write %s', async (Key) => {
    const write = copies.send(new PutObjectCommand({ Bucket, Key, Body: 'x' }));
    await expect(write).rejects.toMatchObject(forbidden);
  });

  // A read and write key from Backblaze's website can delete as well.
  it.runIf(local)('cannot delete', async () => {
    const remove = copies.send(new DeleteObjectCommand({ Bucket, Key: copyKey(randomUUID()) }));
    await expect(remove).rejects.toMatchObject(forbidden);
  });

  it.runIf(local)('cannot list', async () => {
    const list = copies.send(new ListObjectsV2Command({ Bucket, Prefix: 'copies/' }));
    await expect(list).rejects.toMatchObject(forbidden);
  });
});

it('the publisher key cannot write outside products/', async () => {
  const write = publisher.send(new PutObjectCommand({ Bucket, Key: outside, Body: 'x' }));
  await expect(write).rejects.toMatchObject(forbidden);
});

it('goes to AWS with the credentials from the environment when no endpoint is set', async () => {
  vi.stubEnv('S3_ENDPOINT', undefined);
  vi.stubEnv('AWS_REGION', 'eu-west-1');
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'temporary');
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test');
  vi.stubEnv('AWS_SESSION_TOKEN', 'token');
  // Signing is offline, so nothing is sent to AWS.
  const command = new GetObjectCommand({ Bucket, Key: copyKey(orderId) });
  const url = new URL(await getSignedUrl(s3Client('COPIES_'), command));
  vi.unstubAllEnvs();
  expect(url.host).toBe(`${Bucket}.s3.eu-west-1.amazonaws.com`);
  expect(url.searchParams.get('X-Amz-Credential')).toMatch(/^temporary\//);
  expect(url.searchParams.get('X-Amz-Security-Token')).toBe('token');
});

describe('a download link', () => {
  it('downloads the PDF under its own name and lasts 60 seconds', async () => {
    const url = await link();
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('60');

    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="isometric.pdf"',
    );
    expect(await response.text()).toMatch(/^%PDF-/);
  });

  it('is not made for a file that is missing', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect(await presignCopy(randomUUID())).toBeUndefined();
  });

  it('is given up on when storage accepts the connection and never answers', async () => {
    const silent = createServer(() => {}).listen(0);
    vi.stubEnv('S3_ENDPOINT', `http://localhost:${(silent.address() as AddressInfo).port}`);
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const fresh = await import('@/lib/storage');
    expect(await fresh.presignCopy(orderId)).toBeUndefined();
    vi.unstubAllEnvs();
    silent.closeAllConnections();
    silent.close();
  }, 10_000);

  it('is refused without its signature', async () => {
    const url = new URL(await link());
    url.search = '';
    await expectDenied(url, /AccessDenied|UnauthorizedAccess/);
  });

  it('is refused with a changed signature', async () => {
    const url = new URL(await link());
    const signature = url.searchParams.get('X-Amz-Signature')!;
    url.searchParams.set(
      'X-Amz-Signature',
      (signature.startsWith('0') ? '1' : '0') + signature.slice(1),
    );
    await expectDenied(url, /SignatureDoesNotMatch/);
  });

  it('is refused for a different file', async () => {
    const url = await link();
    await expectDenied(url.replace(orderId, otherId), /SignatureDoesNotMatch/);
  });

  it('is refused once it has expired', async () => {
    const command = new GetObjectCommand({ Bucket, Key: copyKey(orderId) });
    const signingDate = new Date(Date.now() - 90_000);
    await expectDenied(
      await getSignedUrl(copies, command, { expiresIn: 60, signingDate }),
      /Request has expired/,
    );
  });
});
