import {
  GetQueueUrlCommand,
  SendMessageCommand,
  SQSClient,
  type SQSClientConfig
} from '@aws-sdk/client-sqs'
import { env, isLocalServiceEndpoint } from '../config/env'

export type QueuePayload = Record<string, unknown>

export interface QueueClient {
  /** Returns the message id. `queue` is a queue name or full URL. */
  send(
    queue: string,
    payload: QueuePayload,
    options?: { delaySeconds?: number }
  ): Promise<string>
  resolveUrl(queue: string): Promise<string>
  close(): void
}

const LOCALSTACK_ACCOUNT_ID = '000000000000'

export function createSqsClient(): SQSClient {
  const endpoint = env.AWS_SQS_ENDPOINT
  const local = isLocalServiceEndpoint(endpoint)
  const config: SQSClientConfig = {
    region: env.AWS_SQS_REGION ?? env.AWS_REGION ?? 'us-east-1',
    ...(endpoint ? { endpoint } : {})
  }
  // Without explicit keys (or with LocalStack's dummy key against real AWS) the SDK
  // falls back to its default chain: IAM role or instance profile.
  const keyId = env.AWS_ACCESS_KEY_ID
  const secret = env.AWS_SECRET_ACCESS_KEY
  if (keyId && secret && (local || keyId !== 'test')) {
    config.credentials = { accessKeyId: keyId, secretAccessKey: secret }
  } else if (local) {
    config.credentials = { accessKeyId: 'test', secretAccessKey: 'test' }
  }
  return new SQSClient(config)
}

export class SqsQueueClient implements QueueClient {
  private readonly client = createSqsClient()
  private readonly urls = new Map<string, string>()

  async resolveUrl(queue: string): Promise<string> {
    if (/^https?:\/\//.test(queue)) {
      return queue
    }
    const cached = this.urls.get(queue)
    if (cached) {
      return cached
    }
    const endpoint = env.AWS_SQS_ENDPOINT
    const url =
      endpoint && isLocalServiceEndpoint(endpoint)
        ? `${endpoint.replace(/\/$/, '')}/${LOCALSTACK_ACCOUNT_ID}/${queue}`
        : (await this.client.send(new GetQueueUrlCommand({ QueueName: queue })))
            .QueueUrl
    if (!url) {
      throw new Error(`SQS queue not found: ${queue}`)
    }
    this.urls.set(queue, url)
    return url
  }

  async send(
    queue: string,
    payload: QueuePayload,
    options: { delaySeconds?: number } = {}
  ): Promise<string> {
    const result = await this.client.send(
      new SendMessageCommand({
        QueueUrl: await this.resolveUrl(queue),
        MessageBody: JSON.stringify(payload),
        DelaySeconds: options.delaySeconds
      })
    )
    if (!result.MessageId) {
      throw new Error(`SQS did not accept the message for ${queue}`)
    }
    return result.MessageId
  }

  close(): void {
    this.client.destroy()
  }
}

export type QueuedMessage = { queue: string; payload: QueuePayload }

/** In-process queue for tests: keeps sent messages until `clear()`. */
export class MemoryQueueClient implements QueueClient {
  readonly messages: QueuedMessage[] = []
  private sequence = 0

  async resolveUrl(queue: string): Promise<string> {
    return `memory://${queue}`
  }

  async send(queue: string, payload: QueuePayload): Promise<string> {
    this.messages.push({ queue, payload })
    this.sequence += 1
    return `memory-${this.sequence}`
  }

  clear(): void {
    this.messages.length = 0
  }

  close(): void {
    this.clear()
  }
}

export function createQueueClient(): QueueClient {
  return env.QUEUE_DRIVER === 'memory'
    ? new MemoryQueueClient()
    : new SqsQueueClient()
}
