import { canDownload, getOrder } from '@/lib/orders';
import { takeTokens } from '@/lib/rate-limit';
import { readSession } from '@/lib/session';
import { presignDownload } from '@/lib/storage';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const sessionHash = await readSession();
  const order = sessionHash && (await getOrder(id, sessionHash));
  if (!order) return new Response('Not found', { status: 404 });
  if (!canDownload(order)) return seeOther(`/orders/${id}`);
  if (!(await takeTokens(request.headers, 'download'))) return seeOther('/limit');
  const url = await presignDownload(order.paperSlug);
  return seeOther(url ?? `/orders/${id}?unavailable=1`);
}

function seeOther(location: string): Response {
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}
