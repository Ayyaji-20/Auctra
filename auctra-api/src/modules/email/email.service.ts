import type { EmailProvider } from '../../infra/email'
import { loadEmailTemplate, renderEmailTemplate } from './emailTemplates'

export type PasswordResetEmailInput = {
  to: string
  resetUrl: string
  validityMinutes: number
}

export type VerificationEmailInput = {
  to: string
  displayName: string
  verificationUrl: string
  validityMinutes: number
}

async function sendTransactional(
  email: EmailProvider,
  input: {
    to: string
    subject: string
    template: string
    values: Record<string, string>
  }
): Promise<void> {
  const text = renderEmailTemplate(
    await loadEmailTemplate(`${input.template}.txt`),
    input.values
  )
  const htmlTemplate = await loadEmailTemplate(`${input.template}.hbs`).catch(
    () => null
  )
  await email.sendEmail(
    {
      recipientEmail: input.to,
      subject: input.subject,
      textContent: text,
      htmlContent: htmlTemplate
        ? renderEmailTemplate(htmlTemplate, input.values)
        : text
    },
    'TRANSACTIONAL'
  )
}

export function sendPasswordResetEmail(
  email: EmailProvider,
  input: PasswordResetEmailInput
): Promise<void> {
  return sendTransactional(email, {
    to: input.to,
    subject: 'Reset your Auctra password',
    template: 'password-reset',
    values: {
      resetUrl: input.resetUrl,
      validityMinutes: String(input.validityMinutes),
      email: input.to
    }
  })
}

export function sendAccountVerificationEmail(
  email: EmailProvider,
  input: VerificationEmailInput
): Promise<void> {
  return sendTransactional(email, {
    to: input.to,
    subject: 'Verify your Auctra account',
    template: 'verify-email',
    values: {
      verificationUrl: input.verificationUrl,
      validityMinutes: String(input.validityMinutes),
      email: input.to,
      displayName: input.displayName
    }
  })
}
