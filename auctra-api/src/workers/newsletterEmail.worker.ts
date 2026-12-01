import { NEWSLETTER_SQS_CONFIG, newsletterQueue } from '../config/newsletter'
import { processNewsletterEmailQueueMessage } from '../modules/newsletter/newsletterJobs.service'
import { newsletterEmailJobSchema } from '../schemas/newsletter'
import { runQueueWorker } from './runQueueWorker'

runQueueWorker({
  name: 'newsletter-email-worker',
  queue: newsletterQueue('email'),
  settings: NEWSLETTER_SQS_CONFIG.emailQueue,
  schema: newsletterEmailJobSchema,
  handle: processNewsletterEmailQueueMessage
})
