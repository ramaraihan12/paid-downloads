import { requestCopy } from '@/lib/copy-queue';
import { canDownload, getOrder } from '@/lib/orders';
import { takeTokens } from '@/lib/rate-limit';
import { readSession } from '@/lib/session';
import { presignCopy } from '@/lib/storage';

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
  let url = await presignCopy(order.id);
  if (!url) {
    // Not made yet, lost on the way, or deleted for its age. Asking again covers all three.
    try {
      const copy = await requestCopy({ orderId: order.id, paper: order.paperSlug });
      if (copy === 'queued') return seeOther(`/orders/${id}?preparing=1`);
      url = await presignCopy(order.id);
    } catch (error) {
      console.error('no personal copy:', error instanceof Error ? error.name : error);
    }
  }
  return seeOther(url ?? `/orders/${id}?unavailable=1`);
}

function seeOther(location: string): Response {
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}
