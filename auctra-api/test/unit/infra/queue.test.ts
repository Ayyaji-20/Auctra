import { describe, expect, it, vi } from 'vitest'
import { MemoryQueueClient } from '../../../src/infra/queue'

describe('SqsQueueClient.resolveUrl', () => {
  it('returns full URLs unchanged', async () => {
    const { SqsQueueClient } = await import('../../../src/infra/queue')
    const client = new SqsQueueClient()
    const url =
      'https://sqs.ap-south-1.amazonaws.com/123456789012/newsletter-processing-queue'
    await expect(client.resolveUrl(url)).resolves.toBe(url)
    client.close()
  })

  it('builds the LocalStack URL from a queue name', async () => {
    vi.stubEnv('AWS_SQS_ENDPOINT', 'http://localhost:4566')
    vi.resetModules()
    try {
      const { SqsQueueClient } = await import('../../../src/infra/queue')
      const client = new SqsQueueClient()
      await expect(client.resolveUrl('some-queue-name')).resolves.toBe(
        'http://localhost:4566/000000000000/some-queue-name'
      )
      client.close()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('MemoryQueueClient', () => {
  it('keeps sent messages until cleared', async () => {
    const queue = new MemoryQueueClient()
    await queue.send('jobs', { id: 1 })
    expect(queue.messages).toEqual([{ queue: 'jobs', payload: { id: 1 } }])
    queue.clear()
    expect(queue.messages).toEqual([])
  })
})
