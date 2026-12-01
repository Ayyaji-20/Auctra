import { config as loadDotenv } from 'dotenv'
import { pointEnvAtTestDatabase } from './helpers/testDatabase'
import { inject, vi } from 'vitest'
import { createMockElasticsearchClient } from './helpers/mockElasticsearchClient'

loadDotenv({ quiet: true })

if (process.env.NODE_ENV === 'production') {
  throw new Error(
    'FATAL: Cannot run automated tests with NODE_ENV=production. Aborting to protect production data.'
  )
}

process.env.NODE_ENV = 'test'
process.env.LOG_LEVEL = 'silent'
process.env.LOG_TO_ELASTICSEARCH = 'false'
process.env.DOTENV_CONFIG_QUIET = 'true'
process.env.JWT_SECRET =
  process.env.JWT_SECRET ?? 'test-jwt-secret-min-32-characters-long'
process.env.PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED = 'false'
process.env.NEWSLETTER_TRIGGER_SECRET =
  'test-newsletter-trigger-secret-32-characters'
process.env.FRONTEND_URL ??= 'http://localhost:3000'
process.env.API_PUBLIC_URL ??= 'http://localhost:3000'

process.env.AWS_ACCESS_KEY_ID ||= 'test'
process.env.AWS_SECRET_ACCESS_KEY ||= 'test'
process.env.AWS_PROFILE = ''
process.env.S3_ENDPOINT ??= 'http://localhost:4566'
process.env.S3_PUBLIC_ENDPOINT ??= process.env.S3_ENDPOINT
process.env.S3_FORCE_PATH_STYLE ??= 'true'

const baseBucket = process.env.S3_BUCKET ?? 'auctra-storage'
process.env.S3_BUCKET = baseBucket.endsWith('-test')
  ? baseBucket
  : `${baseBucket}-test`

const baseLogsIndex = process.env.ELASTICSEARCH_LOGS_INDEX ?? 'auctra-logs'
process.env.ELASTICSEARCH_LOGS_INDEX = baseLogsIndex.endsWith('-test')
  ? baseLogsIndex
  : `${baseLogsIndex}-test`

// This run's own database, created once in test/globalSetup.ts.
process.env.TEST_DATABASE_NAME = inject('testDatabaseName')
process.env.TEST_DATABASE_PREPARED = 'true'
pointEnvAtTestDatabase()

vi.mock('@elastic/elasticsearch', () => {
  return {
    Client: vi.fn().mockImplementation(() => createMockElasticsearchClient())
  }
})
