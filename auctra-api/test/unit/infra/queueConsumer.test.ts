import { describe, expect, it, vi } from 'vitest'
import type { Logger } from 'pino'
import type { Message } from '@aws-sdk/client-sqs'
import {
  createQueueConsumer,
  retryDelaySeconds
} from '../../../src/infra/queueConsumer'

const settings = {
  visibilityTimeoutSeconds: 90,
  heartbeatIntervalSeconds: 25,
  waitTimeSeconds: 15,
  batchSize: 2,
  handleMessageTimeoutMs: 60_000
}

function fakeLogger() {
  return { info: vi.fn(), error: vi.fn(), warn: vi.fn() }
}

function message(receiveCount: number): Message {
  return {
    MessageId: `msg-${receiveCount}`,
    ReceiptHandle: 'receipt',
    Body: '{}',
    Attributes: { ApproximateReceiveCount: String(receiveCount) }
  }
}

describe('createQueueConsumer', () => {
  it('applies the queue settings', () => {
    const consumer = createQueueConsumer({
      queueUrl: 'http://localhost:4566/000000000000/test-queue',
      settings,
      log: fakeLogger() as unknown as Logger,
      handleMessage: async () => {}
    }) as unknown as Record<string, unknown>

    expect(consumer).toMatchObject({
      queueUrl: 'http://localhost:4566/000000000000/test-queue',
      alwaysAcknowledge: true,
      batchSize: 2,
      visibilityTimeout: 90,
      heartbeatInterval: 25,
      waitTimeSeconds: 15,
      handleMessageTimeout: 60_000
    })
    expect(consumer.terminateVisibilityTimeout).toBeTypeOf('function')
  })

  it('logs a failed message with its retry delay', () => {
    const log = fakeLogger()
    const consumer = createQueueConsumer({
      queueUrl: 'http://localhost:4566/000000000000/test-queue',
      settings,
      log: log as unknown as Logger,
      handleMessage: async () => {}
    })

    consumer.emit('processing_error', new Error('timeout'), message(2))

    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'msg-2',
        receiveCount: 2,
        retryInSeconds: 60
      }),
      'queue message failed'
    )
  })
})

describe('retryDelaySeconds', () => {
  it('doubles per attempt and caps at 15 minutes', () => {
    expect([1, 2, 3, 4, 10].map(retryDelaySeconds)).toEqual([
      30, 60, 120, 240, 900
    ])
  })
})
