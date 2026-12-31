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
import { objectKey, presignDownload, s3Client } from '@/lib/storage';

// Runs against whatever S3_ENDPOINT points at, after `pnpm files:publish`. Forbidden calls use
// object names the shop never reads, so nothing is lost if a policy turns out to be too loose.
const Bucket = env('S3_BUCKET');
const endpoint = env('S3_ENDPOINT');
const local = new URL(endpoint).hostname === 'localhost';
const outside = 'private/policy-test.txt';
const unused = 'products/policy-test.txt';

const app = s3Client();
const publisher = s3Client('PUBLISH_');
const linkTo = async (slug: string) => (await presignDownload(slug))!;
const forbidden = { $metadata: { httpStatusCode: 403 } };

// versitygw answers 403 to every bad link. Backblaze B2 answers 401 to unsigned and expired ones.
async function expectDenied(url: string | URL, reason: RegExp) {
  const response = await fetch(url);
  expect([401, 403]).toContain(response.status);
  expect(await response.text()).toMatch(reason);
}

// Without a real object there, a 403 outside products/ could just mean "missing".
describe.runIf(local)('with an object outside products/', () => {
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

it('the publisher key cannot write outside products/', async () => {
  const write = publisher.send(new PutObjectCommand({ Bucket, Key: outside, Body: 'x' }));
  await expect(write).rejects.toMatchObject(forbidden);
});

describe('a download link', () => {
  it('downloads the PDF under its own name and lasts 60 seconds', async () => {
    const url = await linkTo('isometric');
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
    expect(await presignDownload('no-such-paper')).toBeUndefined();
  });

  it('is given up on when storage accepts the connection and never answers', async () => {
    const silent = createServer(() => {}).listen(0);
    vi.stubEnv('S3_ENDPOINT', `http://localhost:${(silent.address() as AddressInfo).port}`);
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const fresh = await import('@/lib/storage');
    expect(await fresh.presignDownload('isometric')).toBeUndefined();
    vi.unstubAllEnvs();
    silent.closeAllConnections();
    silent.close();
  }, 10_000);

  it('is refused without its signature', async () => {
    const url = new URL(await linkTo('isometric'));
    url.search = '';
    await expectDenied(url, /AccessDenied|UnauthorizedAccess/);
  });

  it('is refused with a changed signature', async () => {
    const url = new URL(await linkTo('isometric'));
    const signature = url.searchParams.get('X-Amz-Signature')!;
    url.searchParams.set(
      'X-Amz-Signature',
      (signature.startsWith('0') ? '1' : '0') + signature.slice(1),
    );
    await expectDenied(url, /SignatureDoesNotMatch/);
  });

  it('is refused for a different file', async () => {
    const url = await linkTo('isometric');
    await expectDenied(url.replace('isometric', 'hexagon'), /SignatureDoesNotMatch/);
  });

  it('is refused once it has expired', async () => {
    const command = new GetObjectCommand({ Bucket, Key: objectKey('isometric') });
    const signingDate = new Date(Date.now() - 90_000);
    await expectDenied(
      await getSignedUrl(app, command, { expiresIn: 60, signingDate }),
      /Request has expired/,
    );
  });
});
