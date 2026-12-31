import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from './env';

/** The app's key can only read. `PUBLISH_` selects the key that uploads the files. */
export function s3Client(prefix: '' | 'PUBLISH_' = ''): S3Client {
  return new S3Client({
    endpoint: env('S3_ENDPOINT'),
    region: env('S3_REGION'),
    forcePathStyle: true,
    maxAttempts: 2,
    // Without the last option the SDK only logs a warning when time runs out, and keeps waiting.
    requestHandler: {
      connectionTimeout: 3_000,
      requestTimeout: 3_000,
      throwOnRequestTimeout: true,
    },
    // The SDK's default checksum headers are not supported by every S3-compatible server.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: env(`${prefix}S3_ACCESS_KEY_ID`),
      secretAccessKey: env(`${prefix}S3_SECRET_ACCESS_KEY`),
    },
  });
}

export function objectKey(slug: string): string {
  return `products/${slug}.pdf`;
}

let client: S3Client | undefined;

/**
 * Undefined when the file cannot be read right now. Asking first matters because a signed link to a
 * missing file, or one past the bucket's daily allowance, would show the buyer an XML error. Storage
 * answers 403 to both, so there is no telling them apart here.
 */
export async function presignDownload(slug: string): Promise<string | undefined> {
  client ??= s3Client();
  const file = { Bucket: env('S3_BUCKET'), Key: objectKey(slug) };
  try {
    await client.send(new HeadObjectCommand(file));
  } catch (error) {
    console.error(`${file.Key} cannot be read:`, error instanceof Error ? error.name : error);
    return undefined;
  }
  return getSignedUrl(client, new GetObjectCommand(file), { expiresIn: 60 });
}
