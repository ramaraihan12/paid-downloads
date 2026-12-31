/** Millimetres. */
export type Size = { label: string; width: number; height: number };
type Segment = [x1: number, y1: number, x2: number, y2: number];
/** Millimetres from the top left corner, with round ends. A segment of no length is a dot. */
export type Stroke = { color: string; width: number; segments: Segment[] };
type Drawing = { width: number; height: number; strokes: Stroke[] };

export const sizes = {
  a4: { label: 'A4', width: 210, height: 297 },
  letter: { label: 'US Letter', width: 215.9, height: 279.4 },
} satisfies Record<string, Size>;

const margin = 10;

/** 0 to n, both included. */
const upTo = (n: number) => Array.from({ length: n + 1 }, (_, i) => i);

function grid(xs: number[], ys: number[], width: number, height: number): Segment[] {
  return [
    ...xs.map((x): Segment => [x, 0, x, height]),
    ...ys.map((y): Segment => [0, y, width, y]),
  ];
}

function isometric(maxWidth: number, maxHeight: number): Drawing {
  const side = 5;
  const column = (side * Math.sqrt(3)) / 2;
  const columns = Math.floor(maxWidth / column);
  const rows = Math.floor(maxHeight / side);
  const width = columns * column;
  const height = rows * side;

  const segments = grid(
    upTo(columns).map((i) => i * column),
    [],
    width,
    height,
  );
  // Slanted lines move half a side per column, so they always enter and leave the grid on a column.
  for (let row = 1 - Math.ceil(columns / 2); row < rows; row++) {
    const from = Math.max(0, -2 * row);
    const to = Math.min(columns, 2 * (rows - row));
    const [x1, y1] = [from * column, (row + from / 2) * side];
    const [x2, y2] = [to * column, (row + to / 2) * side];
    segments.push([x1, y1, x2, y2], [x1, height - y1, x2, height - y2]);
  }
  return { width, height, strokes: [{ color: '#8db4dc', width: 0.15, segments }] };
}

function hexagon(maxWidth: number, maxHeight: number): Drawing {
  const side = 8;
  // Every corner falls on a lattice of half a hexagon's width by half a side.
  const [stepX, stepY] = [(side * Math.sqrt(3)) / 2, side / 2];
  const columns = Math.floor(maxWidth / stepX / 2);
  const rows = Math.floor((maxHeight / stepY - 1) / 3);

  // Neighbours share edges. Keying by position draws each one once.
  const edges = new Map<string, Segment>();
  for (let row = 0; row < rows; row++) {
    const inset = row % 2;
    for (let column = 0; column < columns - inset; column++) {
      const [x, y] = [2 * column + inset + 1, 3 * row + 2];
      const around: Segment[] = [
        [x - 1, y - 1, x, y - 2],
        [x, y - 2, x + 1, y - 1],
        [x - 1, y - 1, x - 1, y + 1],
        [x + 1, y - 1, x + 1, y + 1],
        [x - 1, y + 1, x, y + 2],
        [x, y + 2, x + 1, y + 1],
      ];
      for (const edge of around) edges.set(edge.join(), edge);
    }
  }
  const segments = [...edges.values()].map(([x1, y1, x2, y2]): Segment => [
    x1 * stepX,
    y1 * stepY,
    x2 * stepX,
    y2 * stepY,
  ]);
  return {
    width: 2 * columns * stepX,
    height: (3 * rows + 1) * stepY,
    strokes: [{ color: '#b39ccb', width: 0.2, segments }],
  };
}

function millimetre(maxWidth: number, maxHeight: number): Drawing {
  const width = Math.floor(maxWidth / 10) * 10;
  const height = Math.floor(maxHeight / 10) * 10;
  const lines = (wanted: (i: number) => boolean) =>
    grid(upTo(width).filter(wanted), upTo(height).filter(wanted), width, height);
  return {
    width,
    height,
    strokes: [
      { color: '#f6c9a4', width: 0.1, segments: lines((i) => i % 5 !== 0) },
      { color: '#f0a870', width: 0.18, segments: lines((i) => i % 10 === 5) },
      { color: '#e88a45', width: 0.3, segments: lines((i) => i % 10 === 0) },
    ],
  };
}

function logLog(maxWidth: number, maxHeight: number): Drawing {
  const [across, up] = [2, 3];
  // Decades are the same length on both axes, so a slope can be measured with a ruler.
  const decade = Math.floor(Math.min(maxWidth / across, maxHeight / up));
  const [width, height] = [across * decade, up * decade];
  const lines = (digits: number[]) => {
    const along = (decades: number) =>
      upTo(decades - 1).flatMap((d) => digits.map((digit) => (d + Math.log10(digit)) * decade));
    return grid(
      along(across),
      along(up).map((y) => height - y),
      width,
      height,
    );
  };
  return {
    width,
    height,
    strokes: [
      { color: '#8fc3a0', width: 0.13, segments: lines([2, 3, 4, 5, 6, 7, 8, 9]) },
      {
        color: '#4f9a69',
        width: 0.3,
        segments: [...lines([1]), [width, 0, width, height], [0, 0, width, 0]],
      },
    ],
  };
}

function staff(width: number, height: number): Drawing {
  const [staves, tall] = [12, 7];
  const pitch = (height - tall) / (staves - 1);
  const ys = upTo(staves - 1).flatMap((i) => upTo(4).map((line) => i * pitch + (line * tall) / 4));
  return {
    width,
    height,
    strokes: [{ color: '#1c1c1c', width: 0.18, segments: grid([], ys, width, height) }],
  };
}

function dotGrid(maxWidth: number, maxHeight: number): Drawing {
  const spacing = 5;
  const columns = Math.floor(maxWidth / spacing);
  const rows = Math.floor(maxHeight / spacing);
  const segments = upTo(rows).flatMap((row) =>
    upTo(columns).map((column): Segment => {
      const [x, y] = [column * spacing, row * spacing];
      return [x, y, x, y];
    }),
  );
  return {
    width: columns * spacing,
    height: rows * spacing,
    strokes: [{ color: '#8d959b', width: 0.35, segments }],
  };
}

const rulings: Record<string, (maxWidth: number, maxHeight: number) => Drawing> = {
  isometric,
  hexagon,
  millimetre,
  'log-log': logLog,
  staff,
  'dot-grid': dotGrid,
};

const round = (mm: number) => Math.round(mm * 1000) / 1000;

export function drawPaper(slug: string, size: Size): Stroke[] {
  const ruling = rulings[slug];
  if (!ruling) throw new Error(`no ruling for ${slug}`);
  const { width, height, strokes } = ruling(size.width - 2 * margin, size.height - 2 * margin);
  const [left, top] = [(size.width - width) / 2, (size.height - height) / 2];
  return strokes.map((stroke) => ({
    ...stroke,
    segments: stroke.segments.map(([x1, y1, x2, y2]) => [
      round(left + x1),
      round(top + y1),
      round(left + x2),
      round(top + y2),
    ]),
  }));
}
