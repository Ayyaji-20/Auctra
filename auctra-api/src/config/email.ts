import { env } from './env'
import type { EmailCategory } from '../infra/email'

export type PasswordResetSettings = {
  frontendUrl: string
  passwordResetTtlMinutes: number
  templateDir: string
}

export type SesCategoryConfig = {
  from: string
  configurationSetName?: string
}

export type SesEmailConfig = {
  categories: Record<EmailCategory, SesCategoryConfig>
  ses: {
    region: string
    endpoint?: string
    accessKeyId?: string
    secretAccessKey?: string
  }
}

function requireConfig(val: string | undefined, name: string): string {
  if (!val?.trim()) {
    throw new Error(`${name} is not configured`)
  }
  return val.trim()
}

export function requireFrontendUrl(): string {
  return requireConfig(env.FRONTEND_URL, 'FRONTEND_URL')
}

export function getPasswordResetSettings(): PasswordResetSettings {
  return {
    frontendUrl: requireFrontendUrl(),
    passwordResetTtlMinutes: env.PASSWORD_RESET_TTL_MIN,
    templateDir: env.EMAIL_TEMPLATE_DIR
  }
}

export function buildPasswordResetUrl(token: string): string {
  const base = getPasswordResetSettings().frontendUrl.replace(/\/+$/, '')
  return `${base}/reset-password?token=${encodeURIComponent(token)}`
}

export function getSesEmailConfig(): SesEmailConfig {
  return {
    categories: {
      TRANSACTIONAL: {
        from: requireConfig(
          env.EMAIL_FROM_TRANSACTIONAL,
          'EMAIL_FROM_TRANSACTIONAL'
        ),
        configurationSetName: env.AWS_SES_CONFIG_SET_TRANSACTIONAL
      },
      PROPERTY_ALERT: {
        from: requireConfig(
          env.EMAIL_FROM_PROPERTY_ALERT,
          'EMAIL_FROM_PROPERTY_ALERT'
        ),
        configurationSetName: env.AWS_SES_CONFIG_SET_PROPERTY_ALERT
      },
      MARKETING: {
        from: requireConfig(env.EMAIL_FROM_MARKETING, 'EMAIL_FROM_MARKETING'),
        configurationSetName: env.AWS_SES_CONFIG_SET_MARKETING
      }
    },
    ses: {
      region: requireConfig(env.AWS_REGION, 'AWS_REGION'),
      endpoint: env.AWS_SES_ENDPOINT,
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY
    }
  }
}
