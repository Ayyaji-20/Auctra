import { randomUUID } from 'node:crypto'
import {
  SendEmailCommand,
  SESClient,
  type SendEmailCommandInput
} from '@aws-sdk/client-ses'
import type { Logger } from 'pino'
import { env } from '../config/env'
import { getSesEmailConfig } from '../config/email'

export type EmailCategory = 'TRANSACTIONAL' | 'PROPERTY_ALERT' | 'MARKETING'

export type SendEmailInput = {
  recipientEmail: string
  subject: string
  htmlContent?: string
  textContent: string
  emailJobId?: string
  tags?: Record<string, string>
}

export type SendEmailResult = {
  id: string
  status: 'SENT' | 'FAILED'
}

export interface EmailProvider {
  sendEmail(
    input: SendEmailInput,
    category: EmailCategory
  ): Promise<SendEmailResult>
  close(): void
}

class SesEmailProvider implements EmailProvider {
  private client: SESClient | null = null

  constructor(private readonly log: Logger) {}

  /** Created on first send, so a process that never emails needs no SES config. */
  private sesClient(): SESClient {
    if (!this.client) {
      const { ses } = getSesEmailConfig()
      this.client = new SESClient({
        region: ses.region,
        ...(ses.endpoint ? { endpoint: ses.endpoint } : {}),
        ...(ses.accessKeyId && ses.secretAccessKey
          ? {
              credentials: {
                accessKeyId: ses.accessKeyId,
                secretAccessKey: ses.secretAccessKey
              }
            }
          : {})
      })
    }
    return this.client
  }

  async sendEmail(
    input: SendEmailInput,
    category: EmailCategory
  ): Promise<SendEmailResult> {
    const { from, configurationSetName } =
      getSesEmailConfig().categories[category]
    const command: SendEmailCommandInput = {
      Source: from,
      Destination: { ToAddresses: [input.recipientEmail] },
      Message: {
        Subject: { Data: input.subject, Charset: 'UTF-8' },
        Body: {
          Text: { Data: input.textContent, Charset: 'UTF-8' },
          ...(input.htmlContent
            ? { Html: { Data: input.htmlContent, Charset: 'UTF-8' } }
            : {})
        }
      },
      ConfigurationSetName: configurationSetName,
      Tags: input.tags
        ? Object.entries(input.tags).map(([Name, Value]) => ({ Name, Value }))
        : undefined
    }
    const response = await this.sesClient().send(new SendEmailCommand(command))
    const id = response.MessageId ?? randomUUID()
    this.log.info(
      { category, messageId: id, emailJobId: input.emailJobId },
      'email sent'
    )
    return { id, status: 'SENT' }
  }

  close(): void {
    this.client?.destroy()
    this.client = null
  }
}

export type SentEmail = SendEmailInput & { category: EmailCategory }

/** In-process provider for tests: keeps sent emails until `clear()`. */
export class MemoryEmailProvider implements EmailProvider {
  readonly sent: SentEmail[] = []

  async sendEmail(
    input: SendEmailInput,
    category: EmailCategory
  ): Promise<SendEmailResult> {
    this.sent.push({ ...input, category })
    return { id: `memory-${this.sent.length}`, status: 'SENT' }
  }

  lastTo(recipientEmail: string): SentEmail | null {
    return (
      this.sent.findLast((email) => email.recipientEmail === recipientEmail) ??
      null
    )
  }

  clear(): void {
    this.sent.length = 0
  }

  close(): void {
    this.clear()
  }
}

export function createEmailProvider(log: Logger): EmailProvider {
  return env.EMAIL_DRIVER === 'memory'
    ? new MemoryEmailProvider()
    : new SesEmailProvider(log)
}
