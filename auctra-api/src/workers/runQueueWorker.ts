import type { ZodType } from 'zod'
import type { Logger } from 'pino'
import type { Infra } from '../infra'
import {
  createQueueConsumer,
  receiveCountOf,
  type QueueConsumerSettings
} from '../infra/queueConsumer'
import { runWorker } from './runtime'

export type QueueJobContext = Infra & { log: Logger; receiveCount: number }

/**
 * Long-running SQS consumer process. Each message body is validated with `schema`
 * and handed to `handle`; a thrown error leaves the message for a delayed retry.
 */
export function runQueueWorker<Payload>(options: {
  name: string
  queue: string
  settings: QueueConsumerSettings
  schema: ZodType<Payload>
  handle: (context: QueueJobContext, payload: Payload) => Promise<void>
}): void {
  runWorker(options.name, async (infra) => {
    const queueUrl = await infra.queue.resolveUrl(options.queue)
    const consumer = createQueueConsumer({
      queueUrl,
      settings: options.settings,
      log: infra.log,
      handleMessage: async (message) => {
        const receiveCount = receiveCountOf(message)
        const log = infra.log.child({
          messageId: message.MessageId,
          receiveCount
        })
        const payload = options.schema.parse(JSON.parse(message.Body ?? ''))
        await options.handle({ ...infra, log, receiveCount }, payload)
      }
    })
    consumer.start()
    infra.log.info({ queueUrl, ...options.settings }, 'consuming queue')
    return {
      stop: () =>
        new Promise<void>((resolve) => {
          consumer.once('stopped', () => resolve())
          consumer.stop({ abort: false })
        })
    }
  })
}
