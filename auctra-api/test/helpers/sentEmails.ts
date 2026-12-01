import { MemoryEmailProvider, type SentEmail } from '../../src/infra/email'
import type { TestApp } from './buildTestApp'

export function sentEmails(app: TestApp): MemoryEmailProvider {
  const email = app.infra.email
  if (!(email instanceof MemoryEmailProvider)) {
    throw new Error('Tests need EMAIL_DRIVER=memory')
  }
  return email
}

function lastLinkEmail(app: TestApp, linkPattern: RegExp) {
  const email: SentEmail | undefined = sentEmails(app).sent.findLast((sent) =>
    linkPattern.test(sent.textContent)
  )
  const link = email?.textContent.match(linkPattern)?.[0]
  return email && link ? { to: email.recipientEmail, link } : null
}

export function lastPasswordResetEmail(app: TestApp) {
  const email = lastLinkEmail(
    app,
    /https?:\/\/\S*reset-password\?token=[^\s"<]+/
  )
  return email ? { to: email.to, resetUrl: email.link } : null
}

export function lastVerificationEmail(app: TestApp) {
  const email = lastLinkEmail(app, /https?:\/\/\S*verify-email\?token=[^\s"<]+/)
  return email ? { to: email.to, verificationUrl: email.link } : null
}
