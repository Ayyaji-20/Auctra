import type { Message } from '@aws-sdk/client-sqs'
import type { Logger } from 'pino'
import { Consumer } from 'sqs-consumer'
import { createSqsClient } from './queue'

export type QueueConsumerSettings = {
  visibilityTimeoutSeconds: number
  heartbeatIntervalSeconds: number
  waitTimeSeconds: number
  batchSize: number
  handleMessageTimeoutMs: number
}

const RETRY_BASE_SECONDS = 30
/** SQS caps visibility timeout at 12 hours; retries never wait longer than 15 minutes. */
const RETRY_MAX_SECONDS = 900

export function receiveCountOf(message: Message): number {
  return Number(message.Attributes?.ApproximateReceiveCount ?? 1)
}

/** Exponential backoff: a failed message becomes visible again after 30s, 60s, 120s, ... */
export function retryDelaySeconds(receiveCount: number): number {
  return Math.min(
    RETRY_BASE_SECONDS * 2 ** Math.max(0, receiveCount - 1),
    RETRY_MAX_SECONDS
  )
}

export function createQueueConsumer(options: {
  queueUrl: string
  settings: QueueConsumerSettings
  log: Logger
  handleMessage: (message: Message) => Promise<void>
}): Consumer {
  const { queueUrl, settings, log } = options
  const consumer = Consumer.create({
    queueUrl,
    sqs: createSqsClient(),
    handleMessage: async (message) => {
      await options.handleMessage(message)
      return message
    },
    batchSize: settings.batchSize,
    visibilityTimeout: settings.visibilityTimeoutSeconds,
    heartbeatInterval: settings.heartbeatIntervalSeconds,
    waitTimeSeconds: settings.waitTimeSeconds,
    handleMessageTimeout: settings.handleMessageTimeoutMs,
    pollingCompleteWaitTimeMs: settings.handleMessageTimeoutMs,
    alwaysAcknowledge: true,
    terminateVisibilityTimeout: (messages) =>
      retryDelaySeconds(Math.max(...messages.map(receiveCountOf))),
    attributeNames: ['All'],
    messageSystemAttributeNames: [
      'ApproximateReceiveCount',
      'ApproximateFirstReceiveTimestamp'
    ]
  })

  consumer.on('processing_error', (err, message) => {
    const receiveCount = receiveCountOf(message)
    log.error(
      {
        err,
        messageId: message.MessageId,
        receiveCount,
        retryInSeconds: retryDelaySeconds(receiveCount)
      },
      'queue message failed'
    )
  })
  consumer.on('timeout_error', (err, message) => {
    log.error({ err, messageId: message.MessageId }, 'queue message timed out')
  })
  consumer.on('error', (err) => {
    log.error({ err, queueUrl }, 'queue consumer error')
  })
  return consumer
}
