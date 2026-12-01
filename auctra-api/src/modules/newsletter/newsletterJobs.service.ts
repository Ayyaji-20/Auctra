import { Prisma } from '@prisma/client'
import { NEWSLETTER_CONFIG, newsletterQueue } from '../../config/newsletter'
import type { MatchedPropertyCandidate } from '../../dao/newsletterPropertySearch.dao'
import { newsletterEmailSelectionSchema } from '../../schemas/newsletter'
import {
  claimNewsletterEmailJob,
  createNewsletterDeliveries,
  createNewsletterEmailJob,
  findNewsletterEmailJobWithRun,
  findNewsletterSubscriptionById,
  findOrCreateNewsletterRun,
  releaseNewsletterSubscriptionLease,
  updateNewsletterEmailJob,
  updateNewsletterRun,
  updateNewsletterSubscriptionStatus
} from '../../dao/newsletter.dao'
import { addDays } from '../../shared/dates'
import { generatePropertyFingerprint } from '../../lib/propertyFingerprint'
import type {
  NewsletterEmailJobPayload,
  NewsletterJobContext,
  NewsletterProcessingJobPayload
} from '../../interfaces/newsletter.interface'
import { matchPropertiesForSubscription } from './newsletterMatching.service'
import { buildNewsletterEmail } from './newsletterEmailBuilder.service'

/**
 * Newsletter pipeline, one SQS message at a time:
 *   scheduler → [processing queue] → processing job → [email queue] → delivery job → SES
 * Each job is idempotent: a redelivered message finds the run/job already done and skips.
 */

/** Delivery attempts before a failed email gives up and moves the schedule on. */
const MAX_DELIVERY_ATTEMPTS = 5

/**
 * The schedule already moved past this period, so a newsletter went out after it was queued
 * (e.g. the scheduler queued the subscription again while no worker was running).
 */
function periodAlreadySent(
  subscription: { nextRunAt: Date | null },
  periodStart: Date,
  force: boolean | undefined
): boolean {
  return (
    !force &&
    subscription.nextRunAt != null &&
    subscription.nextRunAt > periodStart
  )
}

/** Processing job: match properties for one subscription/period and enqueue the email job. */
export async function processNewsletterProcessingMessage(
  context: NewsletterJobContext,
  payload: NewsletterProcessingJobPayload
): Promise<void> {
  const { subscriptionId, periodStart, force } = payload
  const periodStartDate = new Date(periodStart)

  context.log.info(
    { subscriptionId, periodStart },
    'processing newsletter matching job'
  )

  const subscription = await findNewsletterSubscriptionById(
    context.db,
    subscriptionId
  )
  if (!subscription || subscription.status !== 'ACTIVE') {
    context.log.warn(
      { subscriptionId, status: subscription?.status },
      'newsletter subscription not found or inactive; skipping processing job (message acknowledged & deleted from SQS)'
    )
    return
  }
  if (periodAlreadySent(subscription, periodStartDate, force)) {
    context.log.info(
      { subscriptionId, periodStart, nextRunAt: subscription.nextRunAt },
      'newsletter already sent for this period; skipping processing job'
    )
    return
  }

  // Unique on (subscriptionId, periodStart): a redelivered message reuses the run.
  const run = await findOrCreateNewsletterRun(
    context.db,
    subscriptionId,
    periodStartDate
  )
  if (run.status === 'COMPLETED') {
    context.log.info(
      { runId: run.id, subscriptionId },
      'newsletter run already completed; skipping (message acknowledged & deleted from SQS)'
    )
    return
  }

  try {
    const matchingResult = await matchPropertiesForSubscription(
      context,
      subscriptionId
    )

    await updateNewsletterRun(context.db, run.id, {
      matchedCount: matchingResult.matchedCount,
      selectedCount: matchingResult.selectedCount
    })

    const emailJob = await createNewsletterEmailJob(context.db, {
      runId: run.id,
      subscriptionId,
      payload: {
        periodStart,
        matchedCount: matchingResult.matchedCount,
        selectedCount: matchingResult.selectedCount,
        selectedPropertyIds: matchingResult.matchedProperties.map(
          (p) => p.publicId
        ),
        selectedProperties:
          matchingResult.matchedProperties.map(storedSelection)
      }
    })

    const emailPayload: NewsletterEmailJobPayload = {
      emailJobId: emailJob.id,
      runId: run.id,
      subscriptionId,
      periodStart,
      ...(force ? { force } : {})
    }
    await context.queue.send(newsletterQueue('email'), emailPayload)

    context.log.info(
      {
        runId: run.id,
        emailJobId: emailJob.id,
        selectedCount: matchingResult.selectedCount
      },
      'newsletter matching complete; enqueued email job'
    )
  } catch (err) {
    const message = errorMessage(err)
    context.log.error(
      { err: message || err, subscriptionId, runId: run.id },
      'newsletter matching failed; updating run error'
    )
    await updateNewsletterRun(context.db, run.id, {
      error: message || 'Processing failed'
    }).catch(() => {})
    throw err
  }
}

function storedSelection(property: MatchedPropertyCandidate) {
  return {
    ...property,
    reservePrice: property.reservePrice?.toString() ?? null,
    auctionStartsAt: property.auctionStartsAt?.toISOString() ?? null
  }
}

/**
 * The properties chosen by the processing job. Email jobs queued before the selection was
 * stored only carry ids; those are matched again, as before.
 */
async function selectedProperties(
  context: NewsletterJobContext,
  job: { payload: unknown; subscriptionId: string }
): Promise<MatchedPropertyCandidate[]> {
  const stored = newsletterEmailSelectionSchema.safeParse(job.payload)
  if (!stored.success)
    return (await matchPropertiesForSubscription(context, job.subscriptionId))
      .matchedProperties
  return stored.data.selectedProperties.map((property) => ({
    ...property,
    reservePrice:
      property.reservePrice === null
        ? null
        : new Prisma.Decimal(property.reservePrice),
    auctionStartsAt:
      property.auctionStartsAt === null
        ? null
        : new Date(property.auctionStartsAt)
  }))
}

/** Records what was sent, completes the run and schedules the next one. */
async function finishSentNewsletter(
  db: NewsletterJobContext['db'],
  input: {
    runId: string
    subscriptionId: string
    providerMessageId: string | null
    properties: MatchedPropertyCandidate[]
    nextRunAt: Date
  }
) {
  await db.$transaction(async (tx) => {
    await createNewsletterDeliveries(
      tx,
      input.properties.map((p) => ({
        runId: input.runId,
        subscriptionId: input.subscriptionId,
        propertyId: p.publicId,
        propertyVersion: p.publicSnapshotVersion,
        reservePrice: p.reservePrice,
        auctionStartsAt: p.auctionStartsAt,
        contentFingerprint: generatePropertyFingerprint({
          publicSnapshotVersion: p.publicSnapshotVersion,
          reservePrice: p.reservePrice ? String(p.reservePrice) : null,
          auctionStartsAt: p.auctionStartsAt
            ? p.auctionStartsAt.toISOString()
            : null,
          status: p.status
        }),
        providerMessageId: input.providerMessageId
      }))
    )
    await updateNewsletterRun(tx, input.runId, {
      status: 'COMPLETED',
      completedAt: new Date()
    })
    await releaseNewsletterSubscriptionLease(
      tx,
      input.subscriptionId,
      input.nextRunAt
    )
  })
}

/** Delivery job: render and send the email, record deliveries, close the cycle. */
export async function processNewsletterEmailQueueMessage(
  context: NewsletterJobContext & {
    /** SQS ApproximateReceiveCount for this message. */
    receiveCount?: number
  },
  payload: NewsletterEmailJobPayload
): Promise<void> {
  const { emailJobId, runId, subscriptionId, periodStart } = payload
  const logger = context.log

  logger.info(
    { emailJobId, runId, subscriptionId },
    'processing email delivery job'
  )

  // Atomically QUEUED/FAILED/stale → PROCESSING; zero rows means another worker has it.
  const claimResult = await claimNewsletterEmailJob(context.db, emailJobId)
  if (claimResult.count === 0) {
    await finishIfSentButNotRecorded(context, payload)
    return
  }

  const subscription = await findNewsletterSubscriptionById(
    context.db,
    subscriptionId
  )
  if (!subscription || subscription.status !== 'ACTIVE') {
    logger.warn(
      { subscriptionId, status: subscription?.status },
      'subscription no longer active; marking email job SKIPPED (message acknowledged & deleted from SQS)'
    )
    await updateNewsletterEmailJob(context.db, emailJobId, {
      status: 'SKIPPED',
      errorMessage: 'Subscription is no longer active',
      processedAt: new Date()
    })
    return
  }

  if (periodAlreadySent(subscription, new Date(periodStart), payload.force)) {
    logger.info(
      { emailJobId, subscriptionId, nextRunAt: subscription.nextRunAt },
      'newsletter already sent for this period; marking email job SKIPPED'
    )
    const now = new Date()
    await context.db.$transaction(async (tx) => {
      await updateNewsletterEmailJob(tx, emailJobId, {
        status: 'SKIPPED',
        errorMessage: 'Newsletter already sent for this period',
        processedAt: now
      })
      await updateNewsletterRun(tx, runId, {
        status: 'COMPLETED',
        completedAt: now
      })
    })
    return
  }

  const nextRunAt = addDays(new Date(periodStart), subscription.intervalDays)
  const job = await findNewsletterEmailJobWithRun(context.db, emailJobId)

  let properties: MatchedPropertyCandidate[]
  let providerMessageId: string
  try {
    properties = await selectedProperties(context, {
      payload: job?.payload,
      subscriptionId
    })
    // Supports 0 items as well as 1-5 items.
    const emailContent = await buildNewsletterEmail({
      subscriptionId,
      tokenVersion: subscription.unsubscribeTokenVersion,
      properties
    })
    if (!subscription.user.email) {
      context.log.warn(
        { userId: subscription.userId },
        'newsletter recipient has no email'
      )
      return
    }
    const sendResult = await context.email.sendEmail(
      {
        recipientEmail: subscription.user.email,
        subject: emailContent.subject,
        htmlContent: emailContent.html,
        textContent: emailContent.text,
        emailJobId,
        tags: {
          EmailJobId: emailJobId,
          SubscriptionId: subscriptionId,
          RunId: runId
        }
      },
      'PROPERTY_ALERT'
    )
    providerMessageId = sendResult.id
  } catch (err) {
    await recordDeliveryFailure(context, payload, nextRunAt, err)
    return
  }

  // The email is out: mark it sent first, so a failure below never sends it again.
  await updateNewsletterEmailJob(context.db, emailJobId, {
    status: 'SENT',
    providerMessageId,
    processedAt: new Date()
  })
  await finishSentNewsletter(context.db, {
    runId,
    subscriptionId,
    providerMessageId,
    properties,
    nextRunAt
  })

  logger.info(
    {
      emailJobId,
      runId,
      subscriptionId,
      sentPropertiesCount: properties.length,
      nextRunAt: nextRunAt.toISOString()
    },
    'newsletter email delivery succeeded and cycle finalized'
  )
}

/** A retry after the email went out but its bookkeeping failed: finish it without resending. */
async function finishIfSentButNotRecorded(
  context: NewsletterJobContext,
  payload: NewsletterEmailJobPayload
) {
  const job = await findNewsletterEmailJobWithRun(
    context.db,
    payload.emailJobId
  )
  if (job?.status !== 'SENT' || job.run.status === 'COMPLETED') {
    context.log.info(
      { emailJobId: payload.emailJobId },
      'newsletter email job already claimed or completed; skipping (message acknowledged & deleted from SQS)'
    )
    return
  }
  const subscription = await findNewsletterSubscriptionById(
    context.db,
    payload.subscriptionId
  )
  await finishSentNewsletter(context.db, {
    runId: payload.runId,
    subscriptionId: payload.subscriptionId,
    providerMessageId: job.providerMessageId,
    properties: await selectedProperties(context, job),
    nextRunAt: addDays(
      new Date(payload.periodStart),
      subscription?.intervalDays ?? NEWSLETTER_CONFIG.defaultIntervalDays
    )
  })
  context.log.info(
    { emailJobId: payload.emailJobId },
    'newsletter email was already sent; recorded it without sending again'
  )
}

/** Nothing was sent. Rethrows so SQS retries with backoff, except for a dead address. */
async function recordDeliveryFailure(
  context: NewsletterJobContext & { receiveCount?: number },
  payload: NewsletterEmailJobPayload,
  nextRunAt: Date,
  err: unknown
): Promise<void> {
  const { emailJobId, runId, subscriptionId } = payload
  const logger = context.log
  logger.error(
    { err, emailJobId, runId, subscriptionId },
    'newsletter email delivery failed'
  )
  const message = errorMessage(err)
  const code = errorCode(err)

  // Hard bounce or provider-reported unsubscribe: stop mailing this address.
  if (code === 'UNSUBSCRIBE_REQUESTED' || code === 'PERMANENT_BOUNCE') {
    logger.warn(
      { subscriptionId, code },
      'marking subscription UNSUBSCRIBED due to fatal delivery response; message will be acknowledged & deleted from SQS'
    )
    await updateNewsletterSubscriptionStatus(
      context.db,
      subscriptionId,
      'UNSUBSCRIBED'
    )
    await context.db.$transaction(async (tx) => {
      await updateNewsletterEmailJob(tx, emailJobId, {
        status: 'SKIPPED',
        errorMessage: message || 'Permanent delivery failure',
        processedAt: new Date()
      })
      await updateNewsletterRun(tx, runId, {
        status: 'FAILED',
        error: message || 'Permanent delivery failure',
        completedAt: new Date()
      })
      await releaseNewsletterSubscriptionLease(tx, subscriptionId, nextRunAt)
    })
    // Do not rethrow: acknowledge so a dead address is not retried 5 times.
    return
  }

  const isFinalAttempt = (context.receiveCount ?? 1) >= MAX_DELIVERY_ATTEMPTS
  await context.db.$transaction(async (tx) => {
    await updateNewsletterEmailJob(tx, emailJobId, {
      status: 'FAILED',
      errorMessage: message || 'Unknown send error',
      processedAt: new Date()
    })
    await updateNewsletterRun(tx, runId, {
      ...(isFinalAttempt && { status: 'FAILED' }),
      error: message || 'Unknown send error',
      ...(isFinalAttempt && { completedAt: new Date() })
    })
    if (isFinalAttempt) {
      // Move the schedule on so the subscriber is not stuck after all retries.
      await releaseNewsletterSubscriptionLease(tx, subscriptionId, nextRunAt)
    }
  })

  throw err
}

/** Reads `message`/`code` from any thrown value; providers may throw plain objects. */
function errorField(
  err: unknown,
  field: 'message' | 'code'
): string | undefined {
  if (typeof err !== 'object' || err === null) {
    return undefined
  }
  const value = (err as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : undefined
}

function errorMessage(err: unknown): string | undefined {
  return errorField(err, 'message')
}

function errorCode(err: unknown): string | undefined {
  return errorField(err, 'code')
}
