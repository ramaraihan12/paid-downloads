import type { Paper } from './catalog';
import { drawPaper, sizes, type Size } from './paper';

export const pointsPerMm = 72 / 25.4;
const points = (mm: number) => Number((mm * pointsPerMm).toFixed(4));

function rgb(hex: string): string {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return channels.map((channel) => channel.toFixed(3)).join(' ');
}

function pageContent(slug: string, size: Size): string {
  const barY = size.height - 6;
  return [
    // From here on, units are millimetres and y grows downwards, as in drawPaper.
    `${pointsPerMm.toFixed(8)} 0 0 ${-pointsPerMm.toFixed(8)} 0 ${points(size.height)} cm`,
    '1 J',
    ...drawPaper(slug, size).flatMap(({ color, width, segments }) => [
      `${rgb(color)} RG ${width} w`,
      ...segments.map(([x1, y1, x2, y2]) => `${x1} ${y1} m ${x2} ${y2} l`),
      'S',
    ]),
    // Square ends, so the bar is 50 mm from end to end.
    `0 J 0.35 G 0.4 w 10 ${barY} m 60 ${barY} l S`,
    `BT 0.35 g /F1 2.5 Tf 1 0 0 -1 62 ${barY + 0.9} Tm (Print at 100%. This bar is 50 mm long.) Tj ET`,
  ].join('\n');
}

/** One PDF with an A4 page and a US Letter page. Plain ASCII, and the same bytes every time. */
export function paperPdf(paper: Paper): string {
  const pages = [sizes.a4, sizes.letter];
  const pageId = (index: number) => 5 + index * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Title (${paper.name}, ${paper.ruling}) >>`,
    ...pages.flatMap((size, i) => {
      const content = pageContent(paper.slug, size);
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${points(size.width)} ${points(size.height)}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId(i) + 1} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  // Each xref entry has to be exactly 20 bytes, which is why the lines end in a space.
  const entries = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`);
  return `${pdf}xref
0 ${objects.length + 1}
0000000000 65535 f 
${entries.join('')}trailer
<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>
startxref
${xref}
%%EOF
`;
}
