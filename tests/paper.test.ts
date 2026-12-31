import { describe, expect, it } from 'vitest';
import { GET, generateStaticParams } from '@/app/papers/[file]/route';
import { papers } from '@/lib/catalog';
import { drawPaper, sizes, type Size } from '@/lib/paper';
import { paperPdf } from '@/lib/paper-pdf';

const { a4, letter } = sizes;
const segments = (slug: string, size: Size) => drawPaper(slug, size).flatMap((s) => s.segments);
const unique = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
const gaps = (values: number[]) => values.slice(1).map((value, i) => value - values[i]!);

/** Positions of the vertical (x) or horizontal (y) lines. */
function positions(lines: number[][], axis: 'x' | 'y'): number[] {
  const [from, to] = axis === 'x' ? [0, 2] : [1, 3];
  return unique(lines.filter((line) => line[from] === line[to]).map((line) => line[from]!));
}

/** Coordinates are rounded to a micrometre, so a gap can be off by one. */
function expectAll(values: number[], expected: number) {
  expect(values.length).toBeGreaterThan(0);
  for (const value of values) expect(Math.abs(value - expected)).toBeLessThan(0.0011);
}

describe.each([a4, letter])('rulings on $label', (size) => {
  it.each(papers)('$slug stays inside the 10 mm margin', ({ slug }) => {
    const all = segments(slug, size);
    const xs = all.flatMap(([x1, , x2]) => [x1, x2]);
    const ys = all.flatMap(([, y1, , y2]) => [y1, y2]);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(10);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...xs)).toBeLessThanOrEqual(size.width - 10);
    expect(Math.max(...ys)).toBeLessThanOrEqual(size.height - 10);
  });

  it.each(papers)('$slug draws no line twice', ({ slug }) => {
    const all = segments(slug, size).map((segment) => segment.join());
    expect(new Set(all).size).toBe(all.length);
  });

  it('isometric is made of 5 mm triangles at 30, 90 and 150 degrees', () => {
    const all = segments('isometric', size);
    expectAll(gaps(positions(all, 'x')), (5 * Math.sqrt(3)) / 2);

    const slanted = all.filter(([x1, , x2]) => x1 !== x2);
    const slope = ([x1, y1, x2, y2]: number[]) => (y2! - y1!) / (x2! - x1!);
    for (const line of slanted) expect(Math.abs(slope(line))).toBeCloseTo(Math.tan(Math.PI / 6), 3);
    for (const direction of [1, -1]) {
      const crossings = slanted
        .filter((line) => Math.sign(slope(line)) === direction)
        .map(([x1, y1]) => y1 - (direction * x1) / Math.sqrt(3));
      for (const gap of gaps(unique(crossings))) expect(gap).toBeCloseTo(5, 2);
    }
  });

  it('hexagon has 8 mm sides and stands on a point', () => {
    const all = segments('hexagon', size);
    for (const [x1, y1, x2, y2] of all) expect(Math.hypot(x2 - x1, y2 - y1)).toBeCloseTo(8, 2);
    expect(positions(all, 'x').length).toBeGreaterThan(0);
    expect(positions(all, 'y')).toEqual([]);
  });

  it('millimetre has a line every 1 mm, heavier at 5 and heaviest at 10', () => {
    const strokes = drawPaper('millimetre', size);
    const [thin, medium, heavy] = strokes.map((s) => s.width);
    expect(thin).toBeLessThan(medium!);
    expect(medium).toBeLessThan(heavy!);
    for (const axis of ['x', 'y'] as const) {
      const [, fives, tens] = strokes.map((s) => positions(s.segments, axis));
      expectAll(gaps(positions(segments('millimetre', size), axis)), 1);
      expectAll(gaps(tens!), 10);
      expectAll(gaps(unique([...fives!, ...tens!])), 5);
    }
  });

  it('log-log has 2 decades across and 3 up, of equal length', () => {
    const [digits, decades] = drawPaper('log-log', size).map((s) => s.segments);
    const [xs, ys] = [positions(decades!, 'x'), positions(decades!, 'y')];
    expect([xs.length, ys.length]).toEqual([3, 4]);
    const decade = xs[1]! - xs[0]!;
    expectAll(gaps([...xs]), decade);
    expectAll(gaps([...ys]), decade);

    const expected = [2, 3, 4, 5, 6, 7, 8, 9].map((digit) => Math.log10(digit) * decade);
    const across = positions(digits!, 'x').slice(0, 8);
    const up = positions(digits!, 'y').slice(-8).reverse();
    across.forEach((x, i) => expect(x - xs[0]!).toBeCloseTo(expected[i]!, 2));
    up.forEach((y, i) => expect(ys[3]! - y).toBeCloseTo(expected[i]!, 2));
  });

  it('staff has 12 staves of five lines, 7 mm tall', () => {
    const ys = positions(segments('staff', size), 'y');
    expect(ys).toHaveLength(60);
    for (let i = 0; i < ys.length; i += 5) expectAll(gaps(ys.slice(i, i + 5)), 7 / 4);
  });

  it('dot-grid has a dot every 5 mm', () => {
    const all = segments('dot-grid', size);
    expect(all.every(([x1, y1, x2, y2]) => x1 === x2 && y1 === y2)).toBe(true);
    expectAll(gaps(positions(all, 'x')), 5);
    expectAll(gaps(positions(all, 'y')), 5);
  });
});

it('refuses a slug it cannot draw', () => {
  expect(() => drawPaper('graph', a4)).toThrow('no ruling for graph');
});

describe.each(papers)('PDF of $slug', (paper) => {
  const pdf = paperPdf(paper);

  it('has an A4 page and a US Letter page', () => {
    const boxes = [...pdf.matchAll(/\/MediaBox \[0 0 (\S+) (\S+)\]/g)];
    expect(boxes.map(([, width, height]) => [Number(width), Number(height)])).toEqual([
      [595.2756, 841.8898],
      [612, 792],
    ]);
  });

  it('has an xref table and stream lengths that match the bytes', () => {
    expect(Buffer.byteLength(pdf)).toBe(pdf.length);
    const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(pdf)?.[1]);
    expect(pdf.slice(xref, xref + 5)).toBe('xref\n');
    const entries = pdf.slice(xref).match(/^\d{10} \d{5} [nf] \n/gm)!;
    expect(pdf.slice(xref)).toContain(`xref\n0 ${entries.length}\n`);
    entries.slice(1).forEach((entry, i) => {
      expect(pdf.slice(Number(entry.slice(0, 10)))).toMatch(new RegExp(`^${i + 1} 0 obj\n`));
    });

    const streams = [...pdf.matchAll(/\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)];
    expect(streams).toHaveLength(2);
    for (const [, length, content] of streams) expect(content).toHaveLength(Number(length));
  });

  it('carries a title and a 50 mm bar on both pages, and stays small', () => {
    expect(pdf).toContain(`/Title (${paper.name}, ${paper.ruling})`);
    expect(pdf.match(/ 10 (\S+) m 60 \1 l S\n.*This bar is 50 mm long/g)).toHaveLength(2);
    expect(pdf.length).toBeLessThan(150 * 1024);
    expect(paperPdf(paper)).toBe(pdf);
  });
});

describe('previews', () => {
  it('are generated for the six papers', () => {
    expect(generateStaticParams().map(({ file }) => file)).toEqual(
      papers.map(({ slug }) => `${slug}.svg`),
    );
  });

  it.each(papers)('$slug is an SVG with one path per stroke', async ({ slug }) => {
    const params = Promise.resolve({ file: `${slug}.svg` });
    const response = await GET(new Request('http://localhost'), { params });
    expect(response.headers.get('content-type')).toBe('image/svg+xml');
    const svg = await response.text();
    expect(svg).toContain('viewBox="0 0 210 200"');
    expect(svg.match(/<path /g)).toHaveLength(drawPaper(slug, a4).length);
  });
});
