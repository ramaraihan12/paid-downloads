import { drawPaper, sizes } from './paper';

// Enough to judge the ruling by. The whole sheet is what the shop sells.
const [width, height] = [210, 200];

/** The top of the A4 sheet. One unit is one millimetre. */
export function paperSvg(slug: string): string {
  const paths = drawPaper(slug, sizes.a4).map(({ color, width: weight, segments }) => {
    const d = segments
      .filter(([x1, y1, x2, y2]) => Math.min(x1, x2) <= width && Math.min(y1, y2) <= height)
      .map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`)
      .join('');
    return `<path stroke="${color}" stroke-width="${weight}" d="${d}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#fff"/><g fill="none" stroke-linecap="round">${paths.join('')}</g></svg>`;
}
