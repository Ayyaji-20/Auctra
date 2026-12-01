import { describe, expect, it } from 'vitest'
import { parseEnv } from '../../../src/config/env'

describe('env production auth rules', () => {
  function minimalEnv(overrides: Record<string, string> = {}) {
    return {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://auctra:auctra@localhost:5433/auctra',
      ELASTICSEARCH_URL: 'http://localhost:9200',
      S3_ENDPOINT: 'https://s3.ap-south-1.amazonaws.com',
      AWS_ACCESS_KEY_ID: 'auctra',
      AWS_SECRET_ACCESS_KEY: 'secret',
      S3_BUCKET: 'auctra-storage',
      FRONTEND_URL: 'https://app.example.com',
      API_PUBLIC_URL: 'https://api.example.com',
      JWT_SECRET: 'production-signing-secret-min-32-characters',
      NEWSLETTER_TRIGGER_SECRET: 'production-trigger-secret-min-32-characters',
      ...overrides
    }
  }

  it('rejects environment without JWT_SECRET', () => {
    const { JWT_SECRET: _removed, ...env } = minimalEnv()

    const result = parseEnv(env)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(
        result.error.issues.some((issue) => issue.path.includes('JWT_SECRET'))
      ).toBe(true)
    }
  })

  it('rejects JWT_SECRET shorter than 32 characters', () => {
    const result = parseEnv(minimalEnv({ JWT_SECRET: 'too-short-secret' }))
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(
        result.error.issues.some((issue) => issue.path.includes('JWT_SECRET'))
      ).toBe(true)
    }
  })

  it('accepts production with signing secret', () => {
    const result = parseEnv(minimalEnv())
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.S3_FORCE_PATH_STYLE).toBe(false)
    }
  })

  it('rejects production without FRONTEND_URL', () => {
    const { FRONTEND_URL: _removed, ...env } = minimalEnv()
    const result = parseEnv(env)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        'FRONTEND_URL is required when NODE_ENV=production'
      )
    }
  })

  it('rejects production without API_PUBLIC_URL', () => {
    const { API_PUBLIC_URL: _removed, ...env } = minimalEnv()
    const result = parseEnv(env)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        'API_PUBLIC_URL is required when NODE_ENV=production'
      )
    }
  })

  it('rejects production without NEWSLETTER_TRIGGER_SECRET', () => {
    const { NEWSLETTER_TRIGGER_SECRET: _removed, ...env } = minimalEnv()
    const result = parseEnv(env)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        'NEWSLETTER_TRIGGER_SECRET is required when NODE_ENV=production'
      )
    }
  })

  it('rejects production LocalStack and localhost AWS endpoints', () => {
    const result = parseEnv(
      minimalEnv({
        S3_ENDPOINT: 'http://localhost:4566',
        AWS_SQS_ENDPOINT: 'http://localstack:4566',
        AWS_SES_ENDPOINT: 'http://127.0.0.1:4566',
        API_PUBLIC_URL: 'http://127.0.0.1:3000'
      })
    )
    expect(result.success).toBe(false)
    if (!result.success) {
      const messages = result.error.issues.map((issue) => issue.message)
      expect(messages).toContain(
        'S3_ENDPOINT must not point at localhost or LocalStack when NODE_ENV=production'
      )
      expect(messages).toContain(
        'AWS_SQS_ENDPOINT must not point at localhost or LocalStack when NODE_ENV=production'
      )
      expect(messages).toContain(
        'AWS_SES_ENDPOINT must not point at localhost or LocalStack when NODE_ENV=production'
      )
      expect(messages).toContain(
        'API_PUBLIC_URL must not point at localhost or LocalStack when NODE_ENV=production'
      )
    }
  })

  it('defaults S3_PUBLIC_ENDPOINT to S3_ENDPOINT when omitted', () => {
    const result = parseEnv(
      minimalEnv({
        NODE_ENV: 'development',
        S3_ENDPOINT: 'http://minio:9000'
      })
    )
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.S3_PUBLIC_ENDPOINT).toBe('http://minio:9000')
    }
  })

  it('keeps an explicit S3_PUBLIC_ENDPOINT for presigned upload URLs', () => {
    const result = parseEnv(
      minimalEnv({
        NODE_ENV: 'development',
        S3_ENDPOINT: 'http://minio:9000',
        S3_PUBLIC_ENDPOINT: 'http://localhost:9000'
      })
    )
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.S3_PUBLIC_ENDPOINT).toBe('http://localhost:9000')
      expect(result.data.S3_ENDPOINT).toBe('http://minio:9000')
    }
  })
})
