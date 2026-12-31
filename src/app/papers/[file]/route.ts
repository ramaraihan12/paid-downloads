import { papers } from '@/lib/catalog';
import { paperSvg } from '@/lib/paper-svg';

// Any other file name is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return papers.map(({ slug }) => ({ file: `${slug}.svg` }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  return new Response(paperSvg(file.replace(/\.svg$/, '')), {
    headers: { 'Content-Type': 'image/svg+xml' },
  });
}
