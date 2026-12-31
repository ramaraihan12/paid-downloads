import { PutObjectCommand } from '@aws-sdk/client-s3';
import { papers } from '../src/lib/catalog';
import { env } from '../src/lib/env';
import { paperPdf } from '../src/lib/paper-pdf';
import { objectKey, s3Client } from '../src/lib/storage';

const client = s3Client('PUBLISH_');
for (const paper of papers) {
  const Body = paperPdf(paper);
  await client.send(
    new PutObjectCommand({
      Bucket: env('S3_BUCKET'),
      Key: objectKey(paper.slug),
      Body,
      ContentType: 'application/pdf',
      ContentDisposition: `attachment; filename="${paper.slug}.pdf"`,
    }),
  );
  console.log(`${objectKey(paper.slug)} (${Math.ceil(Body.length / 1024)} KB)`);
}
