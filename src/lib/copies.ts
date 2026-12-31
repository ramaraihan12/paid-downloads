import { grayscale, PDFDocument, StandardFonts } from 'pdf-lib';
import { findPaper } from './catalog';
import { pointsPerMm } from './paper-pdf';
import { readProduct, writeCopy } from './storage';

// The shop and the Lambda function both run this, so it knows nothing about the database or Next.js.

export type CopyJob = { orderId: string; paper: string };

/** Both values end up in object names, so nothing else gets through. */
export function parseCopyJob(body: string): CopyJob {
  const { orderId, paper } = JSON.parse(body) as Record<string, unknown>;
  if (typeof orderId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(orderId)) {
    throw new Error('the job has no valid order id');
  }
  if (typeof paper !== 'string' || !findPaper(paper)) throw new Error('the job has no known paper');
  return { orderId, paper };
}

/** The same input gives the same bytes, so making a copy again changes nothing. */
export async function stampPdf(pdf: Uint8Array, orderId: string): Promise<Uint8Array> {
  const document = await PDFDocument.load(pdf, { updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  const text = `Personal copy, order ${orderId}`;
  const size = 2.5 * pointsPerMm;
  for (const page of document.getPages()) {
    page.drawText(text, {
      // Inside the right margin, on the same line as the note about printing at 100%.
      x: page.getWidth() - 10 * pointsPerMm - font.widthOfTextAtSize(text, size),
      y: 5.1 * pointsPerMm,
      size,
      font,
      color: grayscale(0.35),
    });
  }
  document.setSubject(`Order ${orderId}`);
  return document.save();
}

export async function makeCopy({ orderId, paper }: CopyJob): Promise<void> {
  await writeCopy(orderId, paper, await stampPdf(await readProduct(paper), orderId));
}
