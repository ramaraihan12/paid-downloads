import { makeCopy, parseCopyJob } from '../lib/copies';

type QueueEvent = { Records: { messageId: string; body: string }[] };

/** Reports the messages that failed, so the queue only sends those again. */
export async function handler({ Records }: QueueEvent) {
  const batchItemFailures: { itemIdentifier: string }[] = [];
  await Promise.all(
    Records.map(async ({ messageId, body }) => {
      try {
        await makeCopy(parseCopyJob(body));
      } catch (error) {
        console.error(`${messageId} failed:`, error instanceof Error ? error.name : error);
        batchItemFailures.push({ itemIdentifier: messageId });
      }
    }),
  );
  return { batchItemFailures };
}
