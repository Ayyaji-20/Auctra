import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export async function findNewsletterSubscriptionByUserId(
  db: DbClient,
  userId: string
) {
  return db.newsletterSubscription.findUnique({
    where: { userId },
    include: { criteria: true }
  })
}

export async function findNewsletterSubscriptionById(db: DbClient, id: string) {
  return db.newsletterSubscription.findUnique({
    where: { id },
    include: { criteria: true, user: true }
  })
}

export type NewsletterSubscriptionTerms = {
  intervalDays?: number
  timezone?: string
  consentedAt: Date
  consentTextVersion?: string
  consentSource?: string
  consentIpAddress?: string | null
  nextRunAt: Date
  criteria: Array<{ filters: Prisma.InputJsonValue }>
}

function subscriptionTerms(data: NewsletterSubscriptionTerms) {
  return {
    intervalDays: data.intervalDays ?? 7,
    timezone: data.timezone ?? 'Asia/Kolkata',
    consentedAt: data.consentedAt,
    consentTextVersion: data.consentTextVersion ?? 'v1.0',
    consentSource: data.consentSource ?? 'web_subscription',
    consentIpAddress: data.consentIpAddress,
    nextRunAt: data.nextRunAt
  }
}

function enabledCriteria(data: NewsletterSubscriptionTerms) {
  return data.criteria.map((c) => ({
    filters: c.filters,
    status: 'ENABLED' as const
  }))
}

export async function createNewsletterSubscription(
  db: DbClient,
  data: NewsletterSubscriptionTerms & { userId: string }
) {
  return db.newsletterSubscription.create({
    data: {
      userId: data.userId,
      ...subscriptionTerms(data),
      criteria: { create: enabledCriteria(data) }
    },
    include: { criteria: true }
  })
}

/** Re-subscribes an unsubscribed row with fresh consent and criteria. Throws P2025 if it changed. */
export async function reactivateNewsletterSubscription(
  db: DbClient,
  id: string,
  version: number,
  data: NewsletterSubscriptionTerms
) {
  return db.newsletterSubscription.update({
    where: { id, version, status: 'UNSUBSCRIBED' },
    data: {
      ...subscriptionTerms(data),
      status: 'ACTIVE',
      leaseUntilAt: null,
      version: { increment: 1 },
      criteria: { deleteMany: {}, create: enabledCriteria(data) }
    },
    include: { criteria: true }
  })
}

export async function updateNewsletterSubscriptionStatus(
  db: DbClient,
  id: string,
  status: 'ACTIVE' | 'PAUSED' | 'UNSUBSCRIBED',
  extra?: {
    nextRunAt?: Date | null
    leaseUntilAt?: Date | null
    incrementTokenVersion?: boolean
  }
) {
  return db.newsletterSubscription.update({
    where: { id },
    data: {
      status,
      ...(extra?.nextRunAt !== undefined && { nextRunAt: extra.nextRunAt }),
      ...(extra?.leaseUntilAt !== undefined && {
        leaseUntilAt: extra.leaseUntilAt
      }),
      ...(extra?.incrementTokenVersion && {
        unsubscribeTokenVersion: { increment: 1 }
      })
    }
  })
}

export async function updateNewsletterSubscriptionInterval(
  db: DbClient,
  id: string,
  intervalDays: number
) {
  return db.newsletterSubscription.update({
    where: { id },
    data: { intervalDays }
  })
}

export async function findDueNewsletterSubscriptions(
  db: DbClient,
  now: Date,
  limit: number = 50
) {
  return db.newsletterSubscription.findMany({
    where: {
      status: 'ACTIVE',
      nextRunAt: { lte: now },
      user: { isEmailVerified: true },
      OR: [{ leaseUntilAt: null }, { leaseUntilAt: { lt: now } }]
    },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          displayName: true,
          isEmailVerified: true
        }
      }
    },
    take: limit
  })
}

export async function claimDueNewsletterSubscription(
  db: DbClient,
  id: string,
  leaseUntilAt: Date,
  now: Date
) {
  return db.newsletterSubscription.updateMany({
    where: {
      id,
      status: 'ACTIVE',
      OR: [{ leaseUntilAt: null }, { leaseUntilAt: { lt: now } }]
    },
    data: {
      leaseUntilAt
    }
  })
}

export async function createNewsletterCriterion(
  db: DbClient,
  subscriptionId: string,
  filters: Prisma.InputJsonValue
) {
  return db.newsletterCriterion.create({
    data: {
      subscriptionId,
      filters
    }
  })
}

export async function findNewsletterCriteriaBySubscriptionId(
  db: DbClient,
  subscriptionId: string
) {
  return db.newsletterCriterion.findMany({
    where: { subscriptionId },
    orderBy: { createdAt: 'asc' }
  })
}

export async function updateNewsletterCriterion(
  db: DbClient,
  criterionId: string,
  data: {
    status?: 'ENABLED' | 'DISABLED'
    filters?: Prisma.InputJsonValue
  }
) {
  return db.newsletterCriterion.update({
    where: { id: criterionId },
    data
  })
}

export async function deleteNewsletterCriterion(
  db: DbClient,
  criterionId: string
) {
  return db.newsletterCriterion.delete({
    where: { id: criterionId }
  })
}

export async function findOrCreateNewsletterRun(
  db: DbClient,
  subscriptionId: string,
  periodStart: Date
) {
  return db.newsletterRun.upsert({
    where: {
      subscriptionId_periodStart: {
        subscriptionId,
        periodStart
      }
    },
    update: {},
    create: {
      subscriptionId,
      periodStart,
      status: 'PROCESSING'
    }
  })
}

export async function updateNewsletterRun(
  db: DbClient,
  id: string,
  data: {
    status?: 'PROCESSING' | 'COMPLETED' | 'FAILED'
    matchedCount?: number
    selectedCount?: number
    completedAt?: Date | null
    error?: string | null
  }
) {
  return db.newsletterRun.update({
    where: { id },
    data
  })
}

export async function createNewsletterEmailJob(
  db: DbClient,
  data: {
    runId: string
    subscriptionId: string
    payload?: Prisma.InputJsonValue
  }
) {
  return db.newsletterEmailJob.upsert({
    where: { runId: data.runId },
    update: {},
    create: {
      runId: data.runId,
      subscriptionId: data.subscriptionId,
      status: 'QUEUED',
      payload: data.payload
    }
  })
}

export async function claimNewsletterEmailJob(
  db: DbClient,
  id: string,
  staleThresholdMs: number = 2 * 60 * 1000
) {
  const staleCutoff = new Date(Date.now() - staleThresholdMs)
  return db.newsletterEmailJob.updateMany({
    where: {
      id,
      OR: [
        { status: 'QUEUED' },
        { status: 'FAILED' },
        { status: 'PROCESSING', processedAt: { lt: staleCutoff } }
      ]
    },
    data: {
      status: 'PROCESSING',
      attemptCount: { increment: 1 },
      processedAt: new Date()
    }
  })
}

export async function updateNewsletterEmailJob(
  db: DbClient,
  id: string,
  data: {
    status?: 'QUEUED' | 'PROCESSING' | 'SENT' | 'SKIPPED' | 'FAILED'
    providerMessageId?: string | null
    errorMessage?: string | null
    processedAt?: Date | null
  }
) {
  return db.newsletterEmailJob.update({
    where: { id },
    data
  })
}

export async function findRecentNewsletterDeliveries(
  db: DbClient,
  subscriptionId: string,
  sinceDate: Date
) {
  return db.newsletterDelivery.findMany({
    where: {
      subscriptionId,
      sentAt: { gte: sinceDate }
    },
    select: {
      propertyId: true,
      contentFingerprint: true,
      sentAt: true
    }
  })
}

export async function createNewsletterDeliveries(
  db: DbClient,
  deliveries: Array<{
    runId: string
    subscriptionId: string
    propertyId: string
    propertyVersion?: number
    reservePrice?: Prisma.Decimal | number | null
    auctionStartsAt?: Date | null
    contentFingerprint: string
    providerMessageId?: string | null
  }>
) {
  if (deliveries.length === 0) return []
  return db.newsletterDelivery.createMany({
    data: deliveries.map((d) => ({
      runId: d.runId,
      subscriptionId: d.subscriptionId,
      propertyId: d.propertyId,
      propertyVersion: d.propertyVersion ?? 1,
      reservePrice: d.reservePrice as any,
      auctionStartsAt: d.auctionStartsAt,
      contentFingerprint: d.contentFingerprint,
      providerMessageId: d.providerMessageId
    }))
  })
}

/** End of a newsletter cycle: schedule the next run and release the scheduler lease. */
export async function releaseNewsletterSubscriptionLease(
  db: DbClient,
  id: string,
  nextRunAt: Date
) {
  return db.newsletterSubscription.update({
    where: { id },
    data: { nextRunAt, leaseUntilAt: null }
  })
}

export async function findNewsletterEmailJobWithRun(db: DbClient, id: string) {
  return db.newsletterEmailJob.findUnique({
    where: { id },
    include: { run: true }
  })
}
