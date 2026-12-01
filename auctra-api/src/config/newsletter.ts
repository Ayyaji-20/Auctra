import { env } from './env'

export const NEWSLETTER_CONFIG = {
  defaultTimezone: 'Asia/Kolkata',
  defaultConsentVersion: 'v1.0',
  defaultConsentSource: 'web_subscription',
  defaultIntervalDays: 7,
  minIntervalDays: env.NEWSLETTER_MIN_INTERVAL_DAYS,
  maxIntervalDays: env.NEWSLETTER_MAX_INTERVAL_DAYS,
  maxCriteriaPerSubscription: env.NEWSLETTER_MAX_CRITERIA,
  leaseDurationMs: 10 * 60 * 1000, // 10 minutes lease for claiming due subscriptions
  maxPropertiesPerNewsletter: 5,
  repeatDeliveryLookbackDays: 60,
  emailVerificationTtlMin: env.EMAIL_VERIFICATION_TTL_MIN,
  unsubscribeTokenTtlSeconds: 90 * 24 * 3600 // 90 days
} as const

export const NEWSLETTER_SQS_CONFIG = {
  processingQueue: {
    visibilityTimeoutSeconds: 120,
    heartbeatIntervalSeconds: 30,
    waitTimeSeconds: 20,
    batchSize: 1,
    handleMessageTimeoutMs: 120_000
  },
  emailQueue: {
    visibilityTimeoutSeconds: 60,
    heartbeatIntervalSeconds: 15,
    waitTimeSeconds: 20,
    batchSize: 1,
    handleMessageTimeoutMs: 60_000
  }
} as const

export function newsletterQueue(kind: 'processing' | 'email'): string {
  const queue =
    kind === 'processing'
      ? env.NEWSLETTER_PROCESSING_QUEUE
      : env.NEWSLETTER_EMAIL_QUEUE
  if (!queue) {
    throw new Error(`Newsletter ${kind} queue is not configured`)
  }
  return queue
}
