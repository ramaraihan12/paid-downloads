import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { decodePDFRawStream, PDFArray, PDFDocument, StandardFonts } from 'pdf-lib';
import type { PDFRawStream } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { papers } from '@/lib/catalog';
import { makeCopy, parseCopyJob, stampPdf } from '@/lib/copies';
import { requestCopy } from '@/lib/copy-queue';
import { paperPdf } from '@/lib/paper-pdf';
import { presignCopy } from '@/lib/storage';

const orderId = '5d1f0c3a-7b52-4c1e-9a38-0c6f2e7b9d41';
const job = { orderId, paper: 'isometric' };
const mm = 72 / 25.4;

afterEach(() => {
  vi.unstubAllEnvs();
});

async function read(pdf: Uint8Array) {
  const document = await PDFDocument.load(pdf, { updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  const pages = document.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
    return {
      width: page.getWidth(),
      height: page.getHeight(),
      streams: streams.map((stream) => {
        const raw = document.context.lookup(stream) as PDFRawStream;
        return Buffer.from(decodePDFRawStream(raw).decode()).toString('latin1').trim();
      }),
    };
  });
  return { document, font, pages };
}

describe.each(papers)('a personal copy of $slug', (paper) => {
  const original = Buffer.from(paperPdf(paper));

  it('adds the order number to both pages and changes nothing else', async () => {
    const before = await read(original);
    const { document, font, pages } = await read(await stampPdf(original, orderId));
    expect(document.getSubject()).toBe(`Order ${orderId}`);
    expect(document.getTitle()).toBe(before.document.getTitle());
    expect(document.getModificationDate()).toBeUndefined();
    expect(pages).toHaveLength(2);

    pages.forEach(({ width, height, streams }, i) => {
      expect([width, height]).toEqual([before.pages[i]!.width, before.pages[i]!.height]);
      const [save, drawing, restore, stamp, ...rest] = streams;
      expect([save, drawing, restore]).toEqual(['q', before.pages[i]!.streams[0], 'Q']);
      expect(rest).toEqual([]);

      const text = Buffer.from(/<([0-9A-F]+)> Tj/.exec(stamp!)![1]!, 'hex').toString('latin1');
      expect(text).toBe(`Personal copy, order ${orderId}`);
      const size = Number(/ (\S+) Tf/.exec(stamp!)![1]);
      const [x, y] = /1 0 0 1 (\S+) (\S+) Tm/.exec(stamp!)!.slice(1).map(Number);
      // It ends at the right margin, clear of the note about printing, on the same line.
      expect(x! + font.widthOfTextAtSize(text, size)).toBeCloseTo(width - 10 * mm, 3);
      const note = font.widthOfTextAtSize('Print at 100%. This bar is 50 mm long.', 2.5 * mm);
      expect(x).toBeGreaterThan(62 * mm + note + 5 * mm);
      expect(y).toBeCloseTo(5.1 * mm, 3);
    });
  });

  it('comes out the same every time and leaves the original alone', async () => {
    const input = Uint8Array.from(original);
    const first = await stampPdf(input, orderId);
    expect(Buffer.compare(first, await stampPdf(input, orderId))).toBe(0);
    expect(Buffer.compare(input, original)).toBe(0);
  });
});

describe('parseCopyJob', () => {
  it('reads a job and drops everything else in the message', () => {
    expect(parseCopyJob(JSON.stringify({ ...job, key: 'products/isometric.pdf' }))).toEqual(job);
  });

  it.each([
    ['an order id that is no UUID', JSON.stringify({ ...job, orderId: 'order-1' })],
    ['a path around the order id', JSON.stringify({ ...job, orderId: `../${orderId}` })],
    ['a line after the order id', JSON.stringify({ ...job, orderId: `${orderId}\n` })],
    ['a list with an order id', JSON.stringify({ ...job, orderId: [orderId] })],
    ['a path for a paper', JSON.stringify({ ...job, paper: '../copies/x' })],
    ['a paper the shop does not sell', JSON.stringify({ ...job, paper: 'graph' })],
    ['no paper', JSON.stringify({ orderId })],
    ['null', 'null'],
    ['no JSON', 'isometric'],
  ])('refuses %s', (_, body) => {
    expect(() => parseCopyJob(body)).toThrow();
  });
});

describe('making a copy', () => {
  it('works twice and leaves the same file', async () => {
    const expected = await stampPdf(Buffer.from(paperPdf(papers[0]!)), orderId);
    for (let i = 0; i < 2; i++) {
      await makeCopy(job);
      const file = await fetch((await presignCopy(orderId))!);
      expect(Buffer.compare(await file.bytes(), expected)).toBe(0);
    }
  });

  it('fails for a paper without a file', async () => {
    await expect(makeCopy({ orderId, paper: 'graph' })).rejects.toThrow();
  });
});

describe('requestCopy', () => {
  it('makes the copy right away without a queue', async () => {
    vi.stubEnv('COPIES_QUEUE_URL', '');
    expect(await requestCopy({ ...job, paper: 'staff' })).toBe('made');
    const file = await fetch((await presignCopy(orderId))!);
    expect(file.headers.get('content-disposition')).toBe('attachment; filename="staff.pdf"');
  });

  it('sends the job to the queue, and fails when the queue refuses it', async () => {
    const received: { target?: string; body: Record<string, string> }[] = [];
    let status = 200;
    const queue = createServer(async (request, response) => {
      const body = JSON.parse(Buffer.concat(await request.toArray()).toString());
      received.push({ target: request.headers['x-amz-target'] as string, body });
      const MD5OfMessageBody = createHash('md5').update(body.MessageBody).digest('hex');
      response.writeHead(status, { 'content-type': 'application/x-amz-json-1.0' });
      response.end(
        JSON.stringify(
          status === 200
            ? { MessageId: '1', MD5OfMessageBody }
            : { __type: 'com.amazonaws.sqs#AccessDeniedException' },
        ),
      );
    }).listen(0);
    const url = `http://localhost:${(queue.address() as AddressInfo).port}/000000000000/copies`;
    vi.stubEnv('COPIES_QUEUE_URL', url);
    vi.stubEnv('AWS_REGION', 'us-east-1');
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'test');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test');

    try {
      expect(await requestCopy(job)).toBe('queued');
      expect(received).toEqual([
        {
          target: 'AmazonSQS.SendMessage',
          body: { QueueUrl: url, MessageBody: expect.any(String) },
        },
      ]);
      expect(parseCopyJob(received[0]!.body.MessageBody!)).toEqual(job);

      status = 403;
      await expect(requestCopy(job)).rejects.toMatchObject({ name: 'AccessDeniedException' });
    } finally {
      queue.closeAllConnections();
      queue.close();
    }
  });
});
