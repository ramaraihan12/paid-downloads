import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from './env';

export const clientLimits = {
  maxAttempts: 2,
  // Without the last option the SDK only logs a warning when time runs out, and keeps waiting.
  requestHandler: {
    connectionTimeout: 3_000,
    requestTimeout: 3_000,
    throwOnRequestTimeout: true,
  },
};

/**
 * Every key does one job. The default reads products/, `COPIES_` keeps the personal copies and
 * `PUBLISH_` uploads the papers.
 */
export function s3Client(prefix: '' | 'COPIES_' | 'PUBLISH_' = ''): S3Client {
  const endpoint = process.env.S3_ENDPOINT;
  return new S3Client({
    ...clientLimits,
    // The SDK's default checksum headers are not supported by every S3-compatible server.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    // Without an endpoint this is AWS, where the SDK finds the region and the credentials itself.
    ...(endpoint && {
      endpoint,
      region: env('S3_REGION'),
      forcePathStyle: true,
      credentials: {
        accessKeyId: env(`${prefix}S3_ACCESS_KEY_ID`),
        secretAccessKey: env(`${prefix}S3_SECRET_ACCESS_KEY`),
      },
    }),
  });
}

export function objectKey(slug: string): string {
  return `products/${slug}.pdf`;
}

export function copyKey(orderId: string): string {
  return `copies/${orderId}.pdf`;
}

let products: S3Client | undefined;
let copies: S3Client | undefined;

export async function readProduct(slug: string): Promise<Uint8Array> {
  products ??= s3Client();
  const file = { Bucket: env('S3_BUCKET'), Key: objectKey(slug) };
  const { Body } = await products.send(new GetObjectCommand(file));
  return Body!.transformToByteArray();
}

export async function writeCopy(orderId: string, slug: string, body: Uint8Array): Promise<void> {
  copies ??= s3Client('COPIES_');
  await copies.send(
    new PutObjectCommand({
      Bucket: env('S3_BUCKET'),
      Key: copyKey(orderId),
      Body: body,
      ContentType: 'application/pdf',
      ContentDisposition: `attachment; filename="${slug}.pdf"`,
    }),
  );
}

/**
 * Undefined when the copy cannot be read right now. Asking first matters because a signed link to a
 * missing file, or one past the bucket's daily allowance, would show the buyer an XML error. Storage
 * answers 403 to both, so there is no telling them apart here.
 */
export async function presignCopy(orderId: string): Promise<string | undefined> {
  copies ??= s3Client('COPIES_');
  const file = { Bucket: env('S3_BUCKET'), Key: copyKey(orderId) };
  try {
    await copies.send(new HeadObjectCommand(file));
  } catch (error) {
    console.error(`${file.Key} cannot be read:`, error instanceof Error ? error.name : error);
    return undefined;
  }
  return getSignedUrl(copies, new GetObjectCommand(file), { expiresIn: 60 });
}
