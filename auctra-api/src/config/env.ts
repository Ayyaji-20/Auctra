import path from 'node:path'
import { config as loadDotenv } from 'dotenv'
import { z } from 'zod'

loadDotenv()

const defaultEmailTemplateDir = path.join(
  process.cwd(),
  'src',
  'templates',
  'email'
)

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z.string().default('info'),
    /** Fastify trustProxy: 'true', a hop count, or comma-separated proxy addresses/CIDRs. */
    TRUST_PROXY: z.string().optional(),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
    QUEUE_DRIVER: z.enum(['sqs', 'memory']).optional(),
    EMAIL_DRIVER: z.enum(['ses', 'memory']).optional(),

    DATABASE_URL: z.string().min(1),
    ELASTICSEARCH_URL: z.string().url(),
    LOG_DIR: z.string().default('logs'),
    LOG_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
    LOG_SHIP_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
    LOG_TO_ELASTICSEARCH: z
      .string()
      .optional()
      .transform((v) => v !== 'false' && v !== '0'),
    ELASTICSEARCH_LOGS_INDEX: z.string().default('auctra-logs'),
    ELASTICSEARCH_CATALOGUE_WORKFLOW_INDEX: z
      .string()
      .default('operations_catalogue_workflow'),
    ELASTICSEARCH_REVIEW_CASES_INDEX: z.string().default('operations_review'),
    S3_ENDPOINT: z.string().url().optional(),
    /** Host scrapers use for presigned PUT URLs; defaults to S3_ENDPOINT when that is set. */
    S3_PUBLIC_ENDPOINT: z.string().url().optional(),
    S3_REGION: z.string().default('us-east-1'),
    S3_FORCE_PATH_STYLE: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    S3_BUCKET: z.string().min(1).default('auctra-storage'),
    LOGS_S3_PREFIX: z.string().default('app-logs'),
    INGESTION_UPLOAD_URL_TTL_SEC: z.coerce
      .number()
      .int()
      .positive()
      .default(900),
    PUBLIC_ASSET_URL_TTL_SEC: z.coerce
      .number()
      .int()
      .positive()
      .max(604800)
      .default(604800),
    PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED: z
      .string()
      .optional()
      .transform((v) => v !== 'false' && v !== '0'),
    PUBLIC_DISCOVERY_RATE_LIMIT_MAX: z.coerce
      .number()
      .int()
      .positive()
      .default(60),
    PUBLIC_DISCOVERY_RATE_LIMIT_WINDOW_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(60_000),
    PUBLIC_DISCOVERY_SEARCH_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(3_000),
    PUBLIC_SEARCH_FUZZY: z
      .string()
      .optional()
      .transform((v) => v !== 'false' && v !== '0'),

    AUTH_FAILURE_MAX: z.coerce.number().int().positive().default(20),
    AUTH_FAILURE_WINDOW_MS: z.coerce.number().int().positive().default(60_000),

    JWT_SECRET: z.string().min(32),
    LOGIN_ACCESS_TOKEN_EXPIRE_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(900),
    LOGIN_REFRESH_TOKEN_EXPIRE_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(604_800),

    FRONTEND_URL: z.string().url().optional(),
    API_PUBLIC_URL: z.string().url().optional(),
    EMAIL_FROM_TRANSACTIONAL: z.string().email().optional(),
    EMAIL_FROM_PROPERTY_ALERT: z.string().email().optional(),
    EMAIL_FROM_MARKETING: z.string().email().optional(),
    EMAIL_TEMPLATE_DIR: z.string().default(defaultEmailTemplateDir),
    AWS_REGION: z.string().min(1).optional(),
    AWS_SES_ENDPOINT: z.string().optional(),
    AWS_ACCESS_KEY_ID: z.string().optional(),
    AWS_SECRET_ACCESS_KEY: z.string().optional(),
    AWS_SES_CONFIG_SET_TRANSACTIONAL: z.string().optional(),
    AWS_SES_CONFIG_SET_PROPERTY_ALERT: z.string().optional(),
    AWS_SES_CONFIG_SET_MARKETING: z.string().optional(),
    PASSWORD_RESET_TTL_MIN: z.coerce.number().int().positive().default(10),
    AWS_SNS_ENDPOINT: z.string().optional(),
    AWS_SNS_REGION: z.string().optional(),
    OTP_SIGNING_SECRET: z.string().min(32).optional(),
    OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
    OTP_COOLDOWN_SECONDS: z.coerce.number().int().positive().default(30),
    OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
    GOOGLE_CLIENT_ID: z.string().optional(),

    DATABASE_REPLICA_URL: z.string().min(1).optional(),
    AWS_SQS_REGION: z.string().min(1).optional(),
    AWS_SQS_ENDPOINT: z.string().optional(),
    NEWSLETTER_PROCESSING_QUEUE: z.string().optional(),
    NEWSLETTER_EMAIL_QUEUE: z.string().optional(),
    NEWSLETTER_MAX_CRITERIA: z.coerce.number().int().positive().default(3),
    NEWSLETTER_MIN_INTERVAL_DAYS: z.coerce.number().int().positive().default(1),
    NEWSLETTER_MAX_INTERVAL_DAYS: z.coerce
      .number()
      .int()
      .positive()
      .default(30),
    NEWSLETTER_UNSUBSCRIBE_SECRET: z.string().min(16).optional(),
    /** Shared secret the OS cron sends as `x-cron-secret` to POST /public/newsletter/trigger. */
    NEWSLETTER_TRIGGER_SECRET: z.string().min(32).optional(),
    EMAIL_VERIFICATION_TTL_MIN: z.coerce
      .number()
      .int()
      .positive()
      .default(10080)
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV !== 'production') {
      return
    }
    if (!data.NEWSLETTER_TRIGGER_SECRET) {
      ctx.addIssue({
        code: 'custom',
        message:
          'NEWSLETTER_TRIGGER_SECRET is required when NODE_ENV=production',
        path: ['NEWSLETTER_TRIGGER_SECRET']
      })
    }
    if (!data.FRONTEND_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'FRONTEND_URL is required when NODE_ENV=production',
        path: ['FRONTEND_URL']
      })
    }
    if (!data.API_PUBLIC_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'API_PUBLIC_URL is required when NODE_ENV=production',
        path: ['API_PUBLIC_URL']
      })
    }
    const localEndpoints: Array<[string, string | undefined]> = [
      ['S3_ENDPOINT', data.S3_ENDPOINT],
      ['AWS_SQS_ENDPOINT', data.AWS_SQS_ENDPOINT],
      ['AWS_SES_ENDPOINT', data.AWS_SES_ENDPOINT],
      ['API_PUBLIC_URL', data.API_PUBLIC_URL],
      ['AWS_SNS_ENDPOINT', data.AWS_SNS_ENDPOINT]
    ]
    for (const [path, value] of localEndpoints) {
      if (isLocalServiceEndpoint(value)) {
        ctx.addIssue({
          code: 'custom',
          message: `${path} must not point at localhost or LocalStack when NODE_ENV=production`,
          path: [path]
        })
      }
    }
  })
  .transform((data) => ({
    ...data,
    S3_PUBLIC_ENDPOINT: data.S3_PUBLIC_ENDPOINT ?? data.S3_ENDPOINT,
    QUEUE_DRIVER:
      data.QUEUE_DRIVER ?? (data.NODE_ENV === 'test' ? 'memory' : 'sqs'),
    EMAIL_DRIVER:
      data.EMAIL_DRIVER ?? (data.NODE_ENV === 'test' ? 'memory' : 'ses'),
    TRUST_PROXY: parseTrustProxy(data.TRUST_PROXY)
  }))

function parseTrustProxy(value: string | undefined): boolean | number | string {
  if (!value || value === 'false') {
    return false
  }
  if (value === 'true') {
    return true
  }
  return /^\d+$/.test(value) ? Number(value) : value
}

export function isLocalServiceEndpoint(value: string | undefined): boolean {
  if (!value) {
    return false
  }
  let host = value
  try {
    host = new URL(value).hostname
  } catch {
    host = value
  }
  const normalized = host.toLowerCase()
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized.includes('localstack')
  )
}

export function parseEnv(input: NodeJS.ProcessEnv) {
  return envSchema.safeParse(input)
}

const parsed = parseEnv(process.env)

if (!parsed.success) {
  const messages = parsed.error.issues.map((issue) => issue.message)
  console.error('Invalid environment configuration:', messages.join('; '))
  process.exit(1)
}

export const env = parsed.data
