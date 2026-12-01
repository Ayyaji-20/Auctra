import type { FastifyBaseLogger } from 'fastify'
import type { z } from 'zod'
import type { Infra } from '../infra'
import type {
  createSubscriptionBodySchema,
  newsletterEmailJobSchema,
  newsletterProcessingJobSchema
} from '../schemas/newsletter'

/** What newsletter jobs need from their host: the API or a queue worker. */
export type NewsletterJobContext = Pick<
  Infra,
  'db' | 'replica' | 'queue' | 'email'
> & {
  log: FastifyBaseLogger
}

export type NewsletterProcessingJobPayload = z.infer<
  typeof newsletterProcessingJobSchema
>

export type NewsletterEmailJobPayload = z.infer<typeof newsletterEmailJobSchema>

export type CreateSubscriptionInput = z.infer<
  typeof createSubscriptionBodySchema
>
