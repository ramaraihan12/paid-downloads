import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { makeCopy, type CopyJob } from './copies';
import { clientLimits } from './storage';

let client: SQSClient | undefined;

/** With a queue, a Lambda function makes the copy. Without one, it is made here and now. */
export async function requestCopy(job: CopyJob): Promise<'made' | 'queued'> {
  const QueueUrl = process.env.COPIES_QUEUE_URL;
  if (!QueueUrl) {
    await makeCopy(job);
    return 'made';
  }
  client ??= new SQSClient(clientLimits);
  await client.send(new SendMessageCommand({ QueueUrl, MessageBody: JSON.stringify(job) }));
  return 'queued';
}
