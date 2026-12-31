import type { Currency } from './money';

export type Paper = {
  slug: string;
  name: string;
  ruling: string;
  description: string;
  prices: Record<Currency, number>;
};

export const papers = [
  {
    slug: 'isometric',
    name: 'Isometric grid',
    ruling: '5 mm triangles',
    description:
      'Three sets of lines at 30, 90 and 150 degrees. Draw a box or a pipe run in 3D without a set square.',
    prices: { USD: 400, EUR: 380, JPY: 600 },
  },
  {
    slug: 'hexagon',
    name: 'Hexagon grid',
    ruling: '8 mm sides',
    description:
      'For game maps and quilt patterns. The hexagons stand on a point, so rows read straight across.',
    prices: { USD: 400, EUR: 380, JPY: 600 },
  },
  {
    slug: 'millimetre',
    name: 'Millimetre paper',
    ruling: '1 mm, heavier at 5 and 10',
    description:
      'Plot by hand and read values back off the page. Every tenth line is the heaviest, so you can count in centimetres.',
    prices: { USD: 300, EUR: 280, JPY: 450 },
  },
  {
    slug: 'log-log',
    name: 'Log-log graph',
    ruling: '2 by 3 decades',
    description:
      'Both axes are logarithmic. A power law plots as a straight line, and its slope is the exponent.',
    prices: { USD: 500, EUR: 470, JPY: 750 },
  },
  {
    slug: 'staff',
    name: 'Music staff',
    ruling: '12 staves, 7 mm tall',
    description:
      'Twelve empty staves with room for lyrics or fingering between them. No clefs, so it suits any instrument.',
    prices: { USD: 300, EUR: 280, JPY: 450 },
  },
  {
    slug: 'dot-grid',
    name: 'Dot grid',
    ruling: '5 mm spacing',
    description:
      'Dots pale enough to vanish under handwriting and still line up a table or a wireframe.',
    prices: { USD: 300, EUR: 280, JPY: 450 },
  },
] satisfies Paper[];

export function findPaper(slug: string): Paper | undefined {
  return papers.find((paper) => paper.slug === slug);
}
