import type { FastifyInstance } from 'fastify'
import {
  BadRequestError,
  ConflictError,
  NotFoundError
} from '../../http/errors'
import {
  createNewsletterCriterion,
  createNewsletterSubscription,
  reactivateNewsletterSubscription,
  deleteNewsletterCriterion,
  findNewsletterSubscriptionById,
  findNewsletterSubscriptionByUserId,
  updateNewsletterCriterion,
  updateNewsletterSubscriptionInterval,
  updateNewsletterSubscriptionStatus
} from '../../dao/newsletter.dao'
import { findUserById } from '../../dao/user.dao'
import {
  isPrismaRecordNotFoundError,
  isPrismaUniqueConstraintError
} from '../../infra/prismaErrors'
import { verifyUnsubscribeToken } from '../../lib/newsletterToken'
import { addDays } from '../../shared/dates'
import { NEWSLETTER_CONFIG } from '../../config/newsletter'
import type { CreateSubscriptionInput } from '../../interfaces/newsletter.interface'
import type { Prisma } from '@prisma/client'

export async function createSubscription(
  fastify: FastifyInstance,
  userId: string,
  input: CreateSubscriptionInput,
  clientIp?: string
) {
  const user = await findUserById(fastify.prisma, userId)
  if (!user) {
    throw new NotFoundError('User not found', 'USER_NOT_FOUND')
  }

  if (!user.isEmailVerified) {
    throw new BadRequestError(
      'Email address must be verified before subscribing to the newsletter',
      'EMAIL_UNVERIFIED'
    )
  }

  if (!input.consent) {
    throw new BadRequestError(
      'Explicit consent is required to subscribe to property newsletters',
      'CONSENT_REQUIRED'
    )
  }

  if (!input.criteria || input.criteria.length === 0) {
    throw new BadRequestError(
      'At least one search criterion is required',
      'CRITERIA_REQUIRED'
    )
  }

  if (input.criteria.length > NEWSLETTER_CONFIG.maxCriteriaPerSubscription) {
    throw new BadRequestError(
      `Cannot exceed ${NEWSLETTER_CONFIG.maxCriteriaPerSubscription} criteria per subscription`,
      'MAX_CRITERIA_EXCEEDED'
    )
  }

  const intervalDays =
    input.intervalDays ?? NEWSLETTER_CONFIG.defaultIntervalDays
  if (
    intervalDays < NEWSLETTER_CONFIG.minIntervalDays ||
    intervalDays > NEWSLETTER_CONFIG.maxIntervalDays
  ) {
    throw new BadRequestError(
      `Frequency must be between ${NEWSLETTER_CONFIG.minIntervalDays} and ${NEWSLETTER_CONFIG.maxIntervalDays} days`,
      'INVALID_INTERVAL'
    )
  }

  const existing = await findNewsletterSubscriptionByUserId(
    fastify.prisma,
    userId
  )
  if (existing && existing.status !== 'UNSUBSCRIBED') {
    throw new ConflictError(
      'User already has a newsletter subscription',
      'SUBSCRIPTION_EXISTS'
    )
  }

  const now = new Date()
  const terms = {
    intervalDays,
    timezone: input.timezone ?? NEWSLETTER_CONFIG.defaultTimezone,
    consentedAt: now,
    consentTextVersion: NEWSLETTER_CONFIG.defaultConsentVersion,
    consentSource:
      input.consentSource ?? NEWSLETTER_CONFIG.defaultConsentSource,
    consentIpAddress: clientIp,
    nextRunAt: addDays(now, intervalDays),
    criteria: input.criteria.map((c) => ({
      filters: c.filters as Prisma.InputJsonValue
    }))
  }

  let subscription
  try {
    subscription = existing
      ? await reactivateNewsletterSubscription(
          fastify.prisma,
          existing.id,
          existing.version,
          terms
        )
      : await createNewsletterSubscription(fastify.prisma, { userId, ...terms })
  } catch (error) {
    // A parallel request subscribed or changed the row first.
    if (
      isPrismaUniqueConstraintError(error) ||
      isPrismaRecordNotFoundError(error)
    )
      throw new ConflictError(
        'User already has a newsletter subscription',
        'SUBSCRIPTION_EXISTS'
      )
    throw error
  }

  fastify.log.info(
    { userId, subscriptionId: subscription.id },
    'newsletter subscription created'
  )
  return subscription
}

export async function getSubscription(
  fastify: FastifyInstance,
  userId: string
) {
  const subscription = await findNewsletterSubscriptionByUserId(
    fastify.prisma,
    userId
  )
  if (!subscription) {
    throw new NotFoundError(
      'No newsletter subscription found',
      'SUBSCRIPTION_NOT_FOUND'
    )
  }
  return subscription
}

export async function pauseSubscription(
  fastify: FastifyInstance,
  userId: string
) {
  const subscription = await getSubscription(fastify, userId)
  if (subscription.status === 'PAUSED') {
    return subscription
  }
  if (subscription.status === 'UNSUBSCRIBED') {
    throw new BadRequestError(
      'Cannot pause an unsubscribed newsletter',
      'ALREADY_UNSUBSCRIBED'
    )
  }

  return updateNewsletterSubscriptionStatus(
    fastify.prisma,
    subscription.id,
    'PAUSED',
    {
      leaseUntilAt: null
    }
  )
}

export async function resumeSubscription(
  fastify: FastifyInstance,
  userId: string
) {
  const subscription = await getSubscription(fastify, userId)
  if (subscription.status === 'ACTIVE') {
    return subscription
  }

  const nextRunAt = addDays(new Date(), subscription.intervalDays)

  return updateNewsletterSubscriptionStatus(
    fastify.prisma,
    subscription.id,
    'ACTIVE',
    {
      nextRunAt,
      leaseUntilAt: null
    }
  )
}

export async function updateFrequency(
  fastify: FastifyInstance,
  userId: string,
  intervalDays: number
) {
  if (
    intervalDays < NEWSLETTER_CONFIG.minIntervalDays ||
    intervalDays > NEWSLETTER_CONFIG.maxIntervalDays
  ) {
    throw new BadRequestError(
      `Frequency must be between ${NEWSLETTER_CONFIG.minIntervalDays} and ${NEWSLETTER_CONFIG.maxIntervalDays} days`,
      'INVALID_INTERVAL'
    )
  }

  const subscription = await getSubscription(fastify, userId)
  return updateNewsletterSubscriptionInterval(
    fastify.prisma,
    subscription.id,
    intervalDays
  )
}

const unsubscribePageShell = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Unsubscribe</title>
</head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <p id="status" style="margin:0;padding:24px;text-align:center;font-size:20px;font-weight:600;color:#0b3a40;">STATUS</p>
</body>
</html>`

export function renderUnsubscribePage(token: string): string {
  if (!token) {
    return unsubscribePageShell.replace(
      'STATUS',
      'This unsubscribe link is not valid'
    )
  }

  const page = unsubscribePageShell.replace('STATUS', 'Unsubscribing…')
  return page.replace(
    '</body>',
    `<script>
    const token = ${JSON.stringify(token)};
    const status = document.getElementById('status');
    fetch('/api/v1/public/newsletter/unsubscribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ token })
    }).then(async (response) => {
      const body = await response.json().catch(() => null);
      if (response.ok && body && body.success) {
        status.textContent = 'Unsubscribed';
        return;
      }
      const message = body && body.error && body.error.message
        ? body.error.message
        : 'This unsubscribe link is not valid';
      status.textContent = message;
    }).catch(() => {
      status.textContent = 'This unsubscribe link is not valid';
    });
  </script>
</body>`
  )
}

export async function unsubscribeByToken(
  fastify: FastifyInstance,
  rawToken: string
) {
  const verification = verifyUnsubscribeToken(rawToken)
  if (!verification.valid) {
    throw new BadRequestError(
      'Invalid or expired unsubscribe link',
      'INVALID_UNSUBSCRIBE_TOKEN'
    )
  }

  const subscription = await findNewsletterSubscriptionById(
    fastify.prisma,
    verification.payload.subscriptionId
  )
  if (!subscription) {
    throw new NotFoundError('Subscription not found', 'SUBSCRIPTION_NOT_FOUND')
  }

  if (subscription.status === 'UNSUBSCRIBED') {
    throw new BadRequestError('Already unsubscribed', 'ALREADY_UNSUBSCRIBED')
  }

  if (subscription.unsubscribeTokenVersion !== verification.payload.version) {
    throw new BadRequestError(
      'This unsubscribe link has been superseded or already used',
      'STALE_UNSUBSCRIBE_TOKEN'
    )
  }

  await updateNewsletterSubscriptionStatus(
    fastify.prisma,
    subscription.id,
    'UNSUBSCRIBED',
    {
      nextRunAt: null,
      leaseUntilAt: null,
      incrementTokenVersion: true
    }
  )

  fastify.log.info(
    { subscriptionId: subscription.id },
    'newsletter unsubscribed via token'
  )
  return {
    success: true,
    message: 'You have been successfully unsubscribed from the newsletter.'
  }
}

export async function addCriterion(
  fastify: FastifyInstance,
  userId: string,
  filters: Record<string, unknown>
) {
  const subscription = await getSubscription(fastify, userId)
  if (
    subscription.criteria.length >= NEWSLETTER_CONFIG.maxCriteriaPerSubscription
  ) {
    throw new BadRequestError(
      `Cannot exceed ${NEWSLETTER_CONFIG.maxCriteriaPerSubscription} criteria`,
      'MAX_CRITERIA_EXCEEDED'
    )
  }

  return createNewsletterCriterion(
    fastify.prisma,
    subscription.id,
    filters as Prisma.InputJsonValue
  )
}

export async function updateCriterion(
  fastify: FastifyInstance,
  userId: string,
  criterionId: string,
  input: {
    status?: 'ENABLED' | 'DISABLED'
    filters?: Record<string, unknown>
  }
) {
  const subscription = await getSubscription(fastify, userId)
  const exists = subscription.criteria.some((c) => c.id === criterionId)
  if (!exists) {
    throw new NotFoundError(
      'Criterion not found for this subscription',
      'CRITERION_NOT_FOUND'
    )
  }

  return updateNewsletterCriterion(fastify.prisma, criterionId, {
    status: input.status,
    filters:
      input.filters === undefined
        ? undefined
        : (input.filters as Prisma.InputJsonValue)
  })
}

export async function deleteCriterion(
  fastify: FastifyInstance,
  userId: string,
  criterionId: string
) {
  const subscription = await getSubscription(fastify, userId)
  const exists = subscription.criteria.some((c) => c.id === criterionId)
  if (!exists) {
    throw new NotFoundError(
      'Criterion not found for this subscription',
      'CRITERION_NOT_FOUND'
    )
  }

  if (subscription.criteria.length <= 1) {
    throw new BadRequestError(
      'A subscription must keep at least one criterion',
      'LAST_CRITERION'
    )
  }

  await deleteNewsletterCriterion(fastify.prisma, criterionId)
  return { success: true }
}
