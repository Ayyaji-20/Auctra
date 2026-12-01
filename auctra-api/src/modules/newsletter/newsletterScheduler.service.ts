import type { FastifyBaseLogger } from 'fastify'
import {
  claimDueNewsletterSubscription,
  findDueNewsletterSubscriptions
} from '../../dao/newsletter.dao'
import { NEWSLETTER_CONFIG, newsletterQueue } from '../../config/newsletter'
import type { Infra } from '../../infra'
import type { NewsletterProcessingJobPayload } from '../../interfaces/newsletter.interface'

type SchedulerContext = Pick<Infra, 'db' | 'queue'> & {
  log: FastifyBaseLogger
}

/** Enqueue one subscription for processing right away (manual trigger). */
export async function enqueueNewsletterSubscription(
  context: SchedulerContext,
  subscriptionId: string
): Promise<void> {
  const payload: NewsletterProcessingJobPayload = {
    subscriptionId,
    periodStart: new Date().toISOString(),
    force: true
  }
  await context.queue.send(newsletterQueue('processing'), payload)
}

export async function runNewsletterSchedulerTick(
  context: SchedulerContext
): Promise<number> {
  const now = new Date()
  const queue = newsletterQueue('processing')
  const dueSubscriptions = await findDueNewsletterSubscriptions(
    context.db,
    now,
    50
  )
  const leaseUntilAt = new Date(
    now.getTime() + NEWSLETTER_CONFIG.leaseDurationMs
  )

  let enqueuedCount = 0
  for (const sub of dueSubscriptions) {
    const claimed = await claimDueNewsletterSubscription(
      context.db,
      sub.id,
      leaseUntilAt,
      now
    )
    if (claimed.count === 0) {
      continue
    }
    const payload: NewsletterProcessingJobPayload = {
      subscriptionId: sub.id,
      periodStart: now.toISOString()
    }
    try {
      await context.queue.send(queue, payload)
      enqueuedCount++
      context.log.info(
        { subscriptionId: sub.id, periodStart: payload.periodStart },
        'enqueued due newsletter subscription'
      )
    } catch (error) {
      context.log.error(
        { err: error, subscriptionId: sub.id },
        'failed to enqueue subscription; lease will expire for retry'
      )
    }
  }
  return enqueuedCount
}
