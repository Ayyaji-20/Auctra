import { NEWSLETTER_SQS_CONFIG, newsletterQueue } from '../config/newsletter'
import { processNewsletterProcessingMessage } from '../modules/newsletter/newsletterJobs.service'
import { newsletterProcessingJobSchema } from '../schemas/newsletter'
import { runQueueWorker } from './runQueueWorker'

runQueueWorker({
  name: 'newsletter-processing-worker',
  queue: newsletterQueue('processing'),
  settings: NEWSLETTER_SQS_CONFIG.processingQueue,
  schema: newsletterProcessingJobSchema,
  handle: processNewsletterProcessingMessage
})
