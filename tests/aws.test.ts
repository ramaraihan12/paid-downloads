import { randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PDFDocument } from 'pdf-lib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { requestCopy } from '@/lib/copy-queue';
import { copyKey, objectKey, presignCopy, s3Client } from '@/lib/storage';

// Runs only where the shop has a queue: on AWS, with the shop's own role.
describe.runIf(process.env.COPIES_QUEUE_URL)('the shop on AWS', () => {
  const orderId = randomUUID();
  let link: string;

  beforeAll(async () => {
    expect(await requestCopy({ orderId, paper: 'isometric' })).toBe('queued');
    // Every look at a copy that is not there yet logs an error.
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    link = await vi.waitUntil(() => presignCopy(orderId), { timeout: 60_000, interval: 2_000 });
    log.mockRestore();
  }, 70_000);

  it('gets a personal copy from the Lambda function', async () => {
    const file = await fetch(link);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toBe('attachment; filename="isometric.pdf"');
    expect((await PDFDocument.load(await file.bytes())).getSubject()).toBe(`Order ${orderId}`);
  });

  describe('may not', () => {
    const s3 = s3Client();
    const sqs = new SQSClient();
    const Bucket = process.env.S3_BUCKET;
    const QueueUrl = process.env.COPIES_QUEUE_URL;
    const copy = { Bucket, Key: copyKey(orderId) };
    const product = { Bucket, Key: objectKey('isometric') };
    const state = { Bucket: process.env.STATE_BUCKET, Key: 'shop/terraform.tfstate' };

    it.each([
      ['write a copy', () => s3.send(new PutObjectCommand({ ...copy, Body: 'x' }))],
      ['delete a copy', () => s3.send(new DeleteObjectCommand(copy))],
      ['read a product', () => s3.send(new GetObjectCommand(product))],
      ['write a product', () => s3.send(new PutObjectCommand({ ...product, Body: 'x' }))],
      [
        'write anywhere else',
        () => s3.send(new PutObjectCommand({ Bucket, Key: 'other.txt', Body: 'x' })),
      ],
      ['list the bucket', () => s3.send(new ListObjectsV2Command({ Bucket }))],
      ['read the Terraform state', () => s3.send(new GetObjectCommand(state))],
      ['receive from the queue', () => sqs.send(new ReceiveMessageCommand({ QueueUrl }))],
      [
        'delete from the queue',
        () => sqs.send(new DeleteMessageCommand({ QueueUrl, ReceiptHandle: 'x' })),
      ],
    ])('%s', async (_, call) => {
      await expect(call()).rejects.toMatchObject({ name: expect.stringMatching(/^AccessDenied/) });
    });

    it('call the Lambda function', async () => {
      const region = await sqs.config.region();
      const signer = await sqs.config.signer({
        name: 'sigv4',
        signingName: 'lambda',
        signingRegion: region,
        properties: {},
      });
      const host = `lambda.${region}.amazonaws.com`;
      const path = '/2015-03-31/functions/paid-downloads-copies/invocations';
      const request = { method: 'POST', protocol: 'https:', hostname: host, path, body: '{}' };
      const { headers } = await signer.sign({ ...request, headers: { host } });
      const response = await fetch(`https://${host}${path}`, { ...request, headers });
      expect(response.status).toBe(403);
      // A signature that is wrong is a 403 too.
      expect(response.headers.get('x-amzn-errortype')).toMatch(/^AccessDenied/);
    });
  });

  describe('refuses a link', () => {
    async function expectRefused(url: string | URL, reason: RegExp) {
      const response = await fetch(url);
      expect(response.status).toBe(403);
      expect(await response.text()).toMatch(reason);
    }

    it('without its signature', async () => {
      const url = new URL(link);
      url.search = '';
      await expectRefused(url, /AccessDenied/);
    });

    it('changed to another order', async () => {
      await expectRefused(link.replace(orderId, randomUUID()), /SignatureDoesNotMatch/);
    });

    it('that has expired', async () => {
      const command = new GetObjectCommand({
        Bucket: process.env.S3_BUCKET,
        Key: copyKey(orderId),
      });
      const signingDate = new Date(Date.now() - 90_000);
      const url = await getSignedUrl(s3Client(), command, { expiresIn: 60, signingDate });
      await expectRefused(url, /Request has expired/);
    });
  });
});
