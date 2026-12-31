// Creates the bucket on the S3 server from docker-compose.yml and applies the bucket policy.
import { readFile } from 'node:fs/promises';
import { CreateBucketCommand, PutBucketPolicyCommand, S3Client } from '@aws-sdk/client-s3';
import { env } from '../src/lib/env';

const endpoint = env('S3_ENDPOINT');
if (new URL(endpoint).hostname !== 'localhost')
  throw new Error('this script is for local use only');

const root = new S3Client({
  endpoint,
  region: env('S3_REGION'),
  forcePathStyle: true,
  credentials: { accessKeyId: 'localroot', secretAccessKey: 'local-root-secret' },
});
const Bucket = env('S3_BUCKET');

try {
  await root.send(new CreateBucketCommand({ Bucket }));
} catch (error) {
  if (!(error instanceof Error && error.name === 'BucketAlreadyOwnedByYou')) throw error;
}
await root.send(
  new PutBucketPolicyCommand({
    Bucket,
    Policy: await readFile('infra/s3/bucket-policy.json', 'utf8'),
  }),
);
console.log(`bucket ${Bucket} is ready`);
